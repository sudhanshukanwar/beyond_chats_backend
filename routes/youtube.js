const express = require('express');
const axios = require('axios');
const OpenAI = require('openai');
const db = require('../config/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');

const router = express.Router();

// Initialize OpenAI
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// Get YouTube recommendations based on PDF content
router.get('/recommendations/:pdfId', optionalAuth, async (req, res) => {
  try {
    const pdfId = req.params.pdfId;
    const { maxResults = 10 } = req.query;

    // Verify PDF access
    let query = 'SELECT original_name FROM pdfs WHERE id = ?';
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

    const pdfName = pdfs[0].original_name;

    // Get PDF content for AI analysis
    const [chunks] = await db.execute(
      'SELECT page_number, chunk_text FROM pdf_chunks WHERE pdf_id = ? ORDER BY page_number',
      [pdfId]
    );

    if (chunks.length === 0) {
      return res.status(400).json({ error: 'No content found in PDF' });
    }

    // Combine chunks for context (limit to avoid token limits)
    const pdfContent = chunks.map(chunk => `Page ${chunk.page_number}: ${chunk.chunk_text}`).join('\n\n');
    const limitedContent = pdfContent.substring(0, 4000); // Limit content to avoid token limits

    // Use OpenAI to analyze content and generate search query
    const searchQuery = await generateIntelligentSearchQuery(limitedContent, pdfName);
    const youtubeResponse = await searchYouTubeVideos(searchQuery, maxResults);

    // Save recommendations to database if user is authenticated
    if (req.user) {
      for (const video of youtubeResponse) {
        await db.execute(
          `INSERT INTO youtube_recommendations 
           (user_id, pdf_id, video_id, title, description, thumbnail_url, duration, relevance_score)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE relevance_score = VALUES(relevance_score)`,
          [
            req.user.id,
            pdfId,
            video.id || null,
            video.title || null,
            video.description || null,
            video.thumbnail || null,
            video.duration || null,
            video.relevanceScore || 0
          ]
        );
      }
    }

    res.json({
      recommendations: youtubeResponse,
      searchQuery: searchQuery,
      pdfName: pdfName
    });

  } catch (error) {
    console.error('YouTube recommendations error:', error);
    res.status(500).json({ error: 'Failed to fetch YouTube recommendations' });
  }
});

// Get user's saved recommendations
router.get('/my-recommendations', authenticateToken, async (req, res) => {
  try {
    const [recommendations] = await db.execute(`
      SELECT 
        yr.*,
        p.original_name as pdf_name
      FROM youtube_recommendations yr
      LEFT JOIN pdfs p ON yr.pdf_id = p.id
      WHERE yr.user_id = ?
      ORDER BY yr.created_at DESC
    `, [req.user.id]);

    res.json({ recommendations });

  } catch (error) {
    console.error('Get recommendations error:', error);
    res.status(500).json({ error: 'Failed to fetch recommendations' });
  }
});

// Search YouTube videos by topic
router.get('/search', optionalAuth, async (req, res) => {
  try {
    const { q, maxResults = 10 } = req.query;

    if (!q) {
      return res.status(400).json({ error: 'Search query is required' });
    }

    const videos = await searchYouTubeVideos(q, maxResults);

    res.json({
      videos: videos,
      searchQuery: q
    });

  } catch (error) {
    console.error('YouTube search error:', error);
    res.status(500).json({ error: 'Failed to search YouTube' });
  }
});

// Helper function to generate intelligent search query using OpenAI
async function generateIntelligentSearchQuery(pdfContent, pdfName) {
  try {
    const prompt = `Analyze the following PDF content and generate an intelligent search query for finding relevant educational YouTube videos.

PDF Name: ${pdfName}
Content: ${pdfContent}

Please generate a search query that:
1. Captures the main topics and concepts from the content
2. Uses educational terminology that would find good tutorial videos
3. Is optimized for YouTube search
4. Is concise but comprehensive (max 10 words)
5. Focuses on the most important learning concepts

Respond with ONLY the search query, no additional text or explanation.`;

    const completion = await openai.chat.completions.create({
      model: "gpt-3.5-turbo",
      messages: [
        {
          role: "system",
          content: "You are an expert at analyzing educational content and creating effective search queries for finding relevant YouTube videos. Always respond with just the search query."
        },
        {
          role: "user",
          content: prompt
        }
      ],
      temperature: 0.3,
      max_tokens: 50
    });

    const searchQuery = completion.choices[0].message.content.trim();
    return searchQuery || fallbackKeywordExtraction(pdfContent, pdfName);

  } catch (error) {
    console.error('OpenAI search query generation error:', error);
    // Fallback to basic keyword extraction if OpenAI fails
    return fallbackKeywordExtraction(pdfContent, pdfName);
  }
}

// Fallback function for basic keyword extraction (renamed from extractKeywords)
function fallbackKeywordExtraction(content, pdfName) {
  // Simple keyword extraction - in a real implementation, you might use NLP libraries
  const commonWords = ['the', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'is', 'are', 'was', 'were', 'be', 'been', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might', 'can', 'this', 'that', 'these', 'those', 'a', 'an'];
  
  const words = content.toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter(word => word.length > 3 && !commonWords.includes(word));

  // Get unique words and their frequency
  const wordFreq = {};
  words.forEach(word => {
    wordFreq[word] = (wordFreq[word] || 0) + 1;
  });

  // Sort by frequency and take top keywords
  const keywords = Object.entries(wordFreq)
    .sort(([,a], [,b]) => b - a)
    .slice(0, 10)
    .map(([word]) => word);

  // Add PDF name words
  const pdfWords = pdfName.toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter(word => word.length > 2);

  return [...new Set([...pdfWords, ...keywords])].slice(0, 5).join(' ');
}

// Helper function to search YouTube videos
async function searchYouTubeVideos(query, maxResults = 10) {
  try {
    const apiKey = process.env.YOUTUBE_API_KEY;
    
    if (!apiKey) {
      // Fallback to mock data if API key is not available
      return generateMockVideos(query, maxResults);
    }

    const response = await axios.get('https://www.googleapis.com/youtube/v3/search', {
      params: {
        part: 'snippet',
        q: query + ' education tutorial',
        type: 'video',
        maxResults: maxResults,
        order: 'relevance',
        key: apiKey
      }
    });

    const videos = response.data.items.map(item => ({
      id: item.id.videoId,
      title: item.snippet.title,
      description: item.snippet.description,
      thumbnail: item.snippet.thumbnails.medium?.url || item.snippet.thumbnails.default?.url,
      channelTitle: item.snippet.channelTitle,
      publishedAt: item.snippet.publishedAt,
      duration: null, // YouTube search API doesn't provide duration, would need video details API
      relevanceScore: calculateRelevanceScore(item.snippet.title, item.snippet.description, query)
    }));

    return videos;

  } catch (error) {
    console.error('YouTube API error:', error);
    // Return mock data if API fails
    return generateMockVideos(query, maxResults);
  }
}

// Helper function to calculate relevance score
function calculateRelevanceScore(title, description, query) {
  const queryWords = query.toLowerCase().split(' ');
  const titleWords = title.toLowerCase().split(' ');
  const descWords = description.toLowerCase().split(' ');

  let score = 0;
  
  queryWords.forEach(word => {
    if (titleWords.includes(word)) score += 2;
    if (descWords.includes(word)) score += 1;
  });

  return Math.min(score / queryWords.length, 1.0);
}

// Helper function to generate mock videos when API is not available
function generateMockVideos(query, maxResults) {
  const mockVideos = [
    {
      id: 'dQw4w9WgXcQ',
      title: `${query} - Complete Tutorial`,
      description: `Learn ${query} with this comprehensive educational video. Perfect for students and beginners.`,
      thumbnail: 'https://img.youtube.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
      channelTitle: 'Educational Channel',
      publishedAt: '2023-01-01T00:00:00Z',
      duration: 'PT10M30S',
      relevanceScore: 0.9
    },
    {
      id: 'jNQXAC9IVRw',
      title: `${query} Explained Simply`,
      description: `Simple explanation of ${query} concepts with examples and practice problems.`,
      thumbnail: 'https://img.youtube.com/vi/jNQXAC9IVRw/mqdefault.jpg',
      channelTitle: 'Learn Easy',
      publishedAt: '2023-02-01T00:00:00Z',
      duration: 'PT8M15S',
      relevanceScore: 0.8
    },
    {
      id: 'M7lc1UVf-VE',
      title: `${query} - Advanced Concepts`,
      description: `Advanced topics in ${query} for students who want to go deeper.`,
      thumbnail: 'https://img.youtube.com/vi/M7lc1UVf-VE/mqdefault.jpg',
      channelTitle: 'Advanced Learning',
      publishedAt: '2023-03-01T00:00:00Z',
      duration: 'PT15M45S',
      relevanceScore: 0.7
    }
  ];

  return mockVideos.slice(0, maxResults);
}

module.exports = router;
