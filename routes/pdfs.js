const express = require('express');
const multer = require('../config/multer');
const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const cloudinary = require('../config/cloudinary');
const streamifier = require('streamifier');

const router = express.Router();

// Upload PDF
router.post('/upload', authenticateToken, multer.single('pdf'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No PDF file uploaded' });
    }

    const { originalname, buffer, size, mimetype } = req.file;

    // Upload to Cloudinary as raw (pdf)
    const uploadStream = () => new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: 'beyond_chats/pdfs',
          resource_type: 'raw',
          public_id: undefined,
          filename_override: originalname,
          use_filename: true,
          unique_filename: true,
          format: 'pdf'
        },
        (error, result) => {
          if (error) return reject(error);
          resolve(result);
        }
      );
      streamifier.createReadStream(buffer).pipe(stream);
    });

    const uploadResult = await uploadStream();

    // Save PDF info to database (store Cloudinary URL and public_id)
    const [result] = await db.execute(
      'INSERT INTO pdfs (user_id, filename, original_name, file_path, file_size, cloudinary_public_id, cloudinary_url) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        req.user.id,
        uploadResult.public_id,
        originalname,
        uploadResult.secure_url,
        size,
        uploadResult.public_id,
        uploadResult.secure_url
      ]
    );

    // Extract text from PDF for chunking (optional, can be disabled if environment lacks DOM APIs)
    const parseEnabled = (process.env.PDF_PARSE_ENABLED || 'false').toLowerCase() !== 'false';
    let totalPages = 0;
    if (parseEnabled) {
      try {
        // Lazy require to avoid crashing the process if pdf-parse needs DOM in this environment
        const pdfParse = require('pdf-parse');
        // Use in-memory buffer for parsing
        const pdfData = await pdfParse(buffer);
        const pages = pdfData.text.split('\f');
        totalPages = pages.length;

        for (let i = 0; i < pages.length; i++) {
          const pageText = (pages[i] || '').trim();
          if (pageText.length > 0) {
            await db.execute(
              'INSERT INTO pdf_chunks (pdf_id, page_number, chunk_text, chunk_index) VALUES (?, ?, ?, ?)',
              [result.insertId, i + 1, pageText, i]
            );
          }
        }
      } catch (e) {
        console.warn('PDF parsing disabled or failed; inserting placeholder chunk. Error:', e.message);
        await db.execute(
          'INSERT INTO pdf_chunks (pdf_id, page_number, chunk_text, chunk_index) VALUES (?, ?, ?, ?)',
          [result.insertId, 1, 'Content parsing unavailable in this environment.', 0]
        );
        totalPages = 1;
      }
    } else {
      await db.execute(
        'INSERT INTO pdf_chunks (pdf_id, page_number, chunk_text, chunk_index) VALUES (?, ?, ?, ?)',
        [result.insertId, 1, 'Content parsing disabled by configuration.', 0]
      );
      totalPages = 1;
    }

    res.status(201).json({
      message: 'PDF uploaded successfully',
      pdf: {
        id: result.insertId,
        filename: originalname,
        size: size,
        pages: totalPages
      }
    });
  } catch (error) {
    console.error('PDF upload error:', error);
    
    res.status(500).json({ error: 'PDF upload failed' });
  }
});

// Get user's PDFs
router.get('/my-pdfs', authenticateToken, async (req, res) => {
  try {
    const [pdfs] = await db.execute(
      'SELECT id, original_name, file_size, upload_date, is_seeded FROM pdfs WHERE user_id = ? ORDER BY upload_date DESC',
      [req.user.id]
    );

    res.json({ pdfs });
  } catch (error) {
    console.error('Get PDFs error:', error);
    res.status(500).json({ error: 'Failed to fetch PDFs' });
  }
});

// Get all PDFs (including seeded ones)
router.get('/all', optionalAuth, async (req, res) => {
  try {
    let query = 'SELECT id, original_name, file_size, upload_date, is_seeded FROM pdfs';
    let params = [];

    if (req.user) {
      // Include user's PDFs and seeded PDFs
      query += ' WHERE user_id = ? OR is_seeded = TRUE ORDER BY upload_date DESC';
      params = [req.user.id];
    } else {
      // Only seeded PDFs for non-authenticated users
      query += ' WHERE is_seeded = TRUE ORDER BY upload_date DESC';
    }

    const [pdfs] = await db.execute(query, params);
    res.json({ pdfs });
  } catch (error) {
    console.error('Get all PDFs error:', error);
    res.status(500).json({ error: 'Failed to fetch PDFs' });
  }
});

// Get PDF by ID
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const pdfId = req.params.id;
    
    let query = 'SELECT * FROM pdfs WHERE id = ?';
    let params = [pdfId];

    if (!req.user) {
      // Non-authenticated users can only access seeded PDFs
      query += ' AND is_seeded = TRUE';
    } else {
      // Authenticated users can access their own PDFs or seeded ones
      query += ' AND (user_id = ? OR is_seeded = TRUE)';
      params.push(req.user.id);
    }

    const [pdfs] = await db.execute(query, params);

    if (pdfs.length === 0) {
      return res.status(404).json({ error: 'PDF not found' });
    }

    const pdf = pdfs[0];
    
    // Get PDF chunks
    const [chunks] = await db.execute(
      'SELECT page_number, chunk_text FROM pdf_chunks WHERE pdf_id = ? ORDER BY page_number, chunk_index',
      [pdfId]
    );

    res.json({
      pdf: {
        id: pdf.id,
        original_name: pdf.original_name,
        file_size: pdf.file_size,
        upload_date: pdf.upload_date,
        is_seeded: pdf.is_seeded,
        pages: chunks
      }
    });
  } catch (error) {
    console.error('Get PDF error:', error);
    res.status(500).json({ error: 'Failed to fetch PDF' });
  }
});

// Delete PDF
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const pdfId = req.params.id;

    // Check if PDF belongs to user
    const [pdfs] = await db.execute(
      'SELECT file_path, cloudinary_public_id FROM pdfs WHERE id = ? AND user_id = ?',
      [pdfId, req.user.id]
    );

    if (pdfs.length === 0) {
      return res.status(404).json({ error: 'PDF not found' });
    }

    const pdf = pdfs[0];

    // Delete from Cloudinary if present
    if (pdf.cloudinary_public_id) {
      try {
        await cloudinary.uploader.destroy(pdf.cloudinary_public_id, { resource_type: 'raw' });
      } catch (e) {
        console.warn('Failed to delete Cloudinary asset:', e.message);
      }
    }

    // Delete from database (cascade will handle chunks)
    await db.execute('DELETE FROM pdfs WHERE id = ?', [pdfId]);

    res.json({ message: 'PDF deleted successfully' });
  } catch (error) {
    console.error('Delete PDF error:', error);
    res.status(500).json({ error: 'Failed to delete PDF' });
  }
});

// Serve PDF file
router.get('/:id/file', optionalAuth, async (req, res) => {
  try {
    const pdfId = req.params.id;
    
    let query = 'SELECT file_path, cloudinary_url FROM pdfs WHERE id = ?';
    let params = [pdfId];

    if (!req.user) {
      query += ' AND is_seeded = TRUE';
    } else {
      query += ' AND (user_id = ? OR is_seeded = TRUE)';
      params.push(req.user.id);
    }

    const [pdfs] = await db.execute(query, params);

    if (pdfs.length === 0) {
      return res.status(404).json({ error: 'PDF not found' });
    }

    const record = pdfs[0];
    if (record.cloudinary_url) {
      // Stream from Cloudinary to ensure correct headers for inline PDF viewing
      try {
        const https = require('https');
        res.set('Content-Type', 'application/pdf');
        res.set('Content-Disposition', 'inline');
        https.get(record.cloudinary_url, (cloudRes) => {
          if (cloudRes.statusCode && cloudRes.statusCode >= 400) {
            return res.status(502).json({ error: 'Failed to fetch PDF from Cloudinary' });
          }
          // Prefer the upstream content-type if explicitly provided
          const upstreamType = cloudRes.headers['content-type'];
          if (upstreamType) res.set('Content-Type', upstreamType);
          cloudRes.pipe(res);
        }).on('error', (e) => {
          console.error('Cloudinary stream error:', e.message);
          if (!res.headersSent) res.status(502).json({ error: 'Failed to stream PDF' });
        });
        return;
      } catch (e) {
        console.error('Serve Cloudinary PDF error:', e);
        return res.status(500).json({ error: 'Failed to serve Cloudinary PDF' });
      }
    }

    // Fallback to filesystem serving (legacy records)
    const storedPath = record.file_path;
    const absolutePath = path.isAbsolute(storedPath)
      ? storedPath
      : path.resolve(path.join(__dirname, '..', storedPath.replace(/\\/g, '/')));

    if (!fs.existsSync(absolutePath)) {
      return res.status(404).json({ error: 'PDF file not found on disk' });
    }

    res.set('Content-Type', 'application/pdf');
    res.sendFile(absolutePath, (err) => {
      if (err) {
        console.error('Error sending PDF file:', err);
        if (!res.headersSent) res.status(500).json({ error: 'Failed to send PDF file' });
      }
    });
  } catch (error) {
    console.error('Serve PDF error:', error);
    res.status(500).json({ error: 'Failed to serve PDF' });
  }
});

module.exports = router;
