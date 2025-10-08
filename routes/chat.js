const express = require('express');
const OpenAI = require('openai');
const db = require('../config/database');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

// Initialize OpenAI
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// Create new chat session
router.post('/sessions', authenticateToken, async (req, res) => {
  try {
    const { title } = req.body;

    const [result] = await db.execute(
      'INSERT INTO chat_sessions (user_id, title) VALUES (?, ?)',
      [req.user.id, title || 'New Chat']
    );

    res.status(201).json({
      message: 'Chat session created',
      session: {
        id: result.insertId,
        title: title || 'New Chat',
        created_at: new Date()
      }
    });
  } catch (error) {
    console.error('Create session error:', error);
    res.status(500).json({ error: 'Failed to create chat session' });
  }
});

// Get user's chat sessions
router.get('/sessions', authenticateToken, async (req, res) => {
  try {
    const [sessions] = await db.execute(
      'SELECT id, title, created_at, updated_at FROM chat_sessions WHERE user_id = ? ORDER BY updated_at DESC',
      [req.user.id]
    );

    res.json({ sessions });
  } catch (error) {
    console.error('Get sessions error:', error);
    res.status(500).json({ error: 'Failed to fetch chat sessions' });
  }
});

// Get chat messages for a session
router.get('/sessions/:id/messages', authenticateToken, async (req, res) => {
  try {
    const sessionId = req.params.id;

    // Verify session belongs to user
    const [sessions] = await db.execute(
      'SELECT id FROM chat_sessions WHERE id = ? AND user_id = ?',
      [sessionId, req.user.id]
    );

    if (sessions.length === 0) {
      return res.status(404).json({ error: 'Chat session not found' });
    }

    const [messages] = await db.execute(
      'SELECT id, role, content, citations, created_at FROM chat_messages WHERE session_id = ? ORDER BY created_at ASC',
      [sessionId]
    );

    res.json({ messages });
  } catch (error) {
    console.error('Get messages error:', error);
    res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

// Send message to chat
router.post('/sessions/:id/messages', authenticateToken, async (req, res) => {
  try {
    const sessionId = req.params.id;
    const { message, pdfId } = req.body;

    if (!message) {
      return res.status(400).json({ error: 'Message is required' });
    }

    // Verify session belongs to user
    const [sessions] = await db.execute(
      'SELECT id FROM chat_sessions WHERE id = ? AND user_id = ?',
      [sessionId, req.user.id]
    );

    if (sessions.length === 0) {
      return res.status(404).json({ error: 'Chat session not found' });
    }

    // Save user message
    const [userMessageResult] = await db.execute(
      'INSERT INTO chat_messages (session_id, role, content) VALUES (?, ?, ?)',
      [sessionId, 'user', message]
    );

    // Get relevant PDF content for RAG
    let pdfContext = '';
    let citations = [];

    if (pdfId) {
      const [chunks] = await db.execute(
        `SELECT page_number, chunk_text 
         FROM pdf_chunks 
         WHERE pdf_id = ? 
         ORDER BY page_number, chunk_index`,
        [pdfId]
      );

      if (chunks.length > 0) {
        // Simple keyword matching for relevant chunks
        const messageWords = message.toLowerCase().split(' ');
        const relevantChunks = chunks.filter(chunk => {
          const chunkText = chunk.chunk_text.toLowerCase();
          return messageWords.some(word => 
            word.length > 3 && chunkText.includes(word)
          );
        }).slice(0, 5); // Limit to 5 most relevant chunks

        if (relevantChunks.length > 0) {
          pdfContext = relevantChunks.map(chunk => 
            `Page ${chunk.page_number}: ${chunk.chunk_text}`
          ).join('\n\n');
          
          citations = relevantChunks.map(chunk => ({
            page: chunk.page_number,
            text: chunk.chunk_text.substring(0, 200) + '...'
          }));
        }
      }
    }

    // Prepare context for OpenAI
    const systemPrompt = `You are an AI teaching assistant helping students learn from their course materials. 
    ${pdfContext ? `Here is relevant content from their coursebook:\n\n${pdfContext}\n\n` : ''}
    Answer their questions based on this content when available, and provide helpful explanations. 
    Always be encouraging and educational. If you reference specific content, mention the page number.`;

    // Get recent conversation history
    const [recentMessages] = await db.execute(
      'SELECT role, content FROM chat_messages WHERE session_id = ? ORDER BY created_at DESC LIMIT 10',
      [sessionId]
    );

    const conversationHistory = recentMessages.reverse().map(msg => ({
      role: msg.role,
      content: msg.content
    }));

    // Add current user message
    conversationHistory.push({
      role: 'user',
      content: message
    });

    // Call OpenAI API
    const completion = await openai.chat.completions.create({
      model: "gpt-4.1-mini",
      messages: [
        { role: "system", content: systemPrompt },
        ...conversationHistory
      ],
      temperature: 0.7,
      max_tokens: 1000
    });

    const assistantResponse = completion.choices[0].message.content;

    // Save assistant message
    const [assistantMessageResult] = await db.execute(
      'INSERT INTO chat_messages (session_id, role, content, citations) VALUES (?, ?, ?, ?)',
      [sessionId, 'assistant', assistantResponse, JSON.stringify(citations)]
    );

    // Update session timestamp
    await db.execute(
      'UPDATE chat_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [sessionId]
    );

    res.json({
      message: 'Message sent successfully',
      response: {
        id: assistantMessageResult.insertId,
        role: 'assistant',
        content: assistantResponse,
        citations: citations,
        created_at: new Date()
      }
    });

  } catch (error) {
    console.error('Send message error:', error);
    res.status(500).json({ error: 'Failed to send message' });
  }
});

// Delete chat session
router.delete('/sessions/:id', authenticateToken, async (req, res) => {
  try {
    const sessionId = req.params.id;

    const [result] = await db.execute(
      'DELETE FROM chat_sessions WHERE id = ? AND user_id = ?',
      [sessionId, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Chat session not found' });
    }

    res.json({ message: 'Chat session deleted successfully' });
  } catch (error) {
    console.error('Delete session error:', error);
    res.status(500).json({ error: 'Failed to delete chat session' });
  }
});

// Update session title
router.put('/sessions/:id', authenticateToken, async (req, res) => {
  try {
    const sessionId = req.params.id;
    const { title } = req.body;

    if (!title) {
      return res.status(400).json({ error: 'Title is required' });
    }

    const [result] = await db.execute(
      'UPDATE chat_sessions SET title = ? WHERE id = ? AND user_id = ?',
      [title, sessionId, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Chat session not found' });
    }

    res.json({ message: 'Session title updated successfully' });
  } catch (error) {
    console.error('Update session error:', error);
    res.status(500).json({ error: 'Failed to update session' });
  }
});

module.exports = router;
