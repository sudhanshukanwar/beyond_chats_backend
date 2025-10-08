const express = require('express');
const db = require('../config/database');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

// Get user's progress dashboard
router.get('/dashboard', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;

    // Get overall statistics
    const [stats] = await db.execute(`
      SELECT 
        COUNT(DISTINCT q.id) as total_quizzes,
        COUNT(DISTINCT qa.id) as total_attempts,
        AVG(qa.score / qa.total_questions * 100) as average_score,
        COUNT(DISTINCT cs.id) as total_chat_sessions,
        COUNT(DISTINCT p.id) as total_pdfs
      FROM users u
      LEFT JOIN quizzes q ON u.id = q.user_id
      LEFT JOIN quiz_attempts qa ON u.id = qa.user_id
      LEFT JOIN chat_sessions cs ON u.id = cs.user_id
      LEFT JOIN pdfs p ON u.id = p.user_id
      WHERE u.id = ?
    `, [userId]);

    // Get recent quiz attempts
    const [recentAttempts] = await db.execute(`
      SELECT 
        qa.id,
        qa.score,
        qa.total_questions,
        qa.completed_at,
        q.title as quiz_title,
        p.original_name as pdf_name
      FROM quiz_attempts qa
      JOIN quizzes q ON qa.quiz_id = q.id
      LEFT JOIN pdfs p ON q.pdf_id = p.id
      WHERE qa.user_id = ?
      ORDER BY qa.completed_at DESC
      LIMIT 10
    `, [userId]);

    // Get topic-wise progress
    const [topicProgress] = await db.execute(`
      SELECT 
        topic,
        strength_score,
        total_quizzes,
        average_score,
        last_updated
      FROM user_progress
      WHERE user_id = ?
      ORDER BY last_updated DESC
    `, [userId]);

    // Get strength and weakness areas
    const [strengths] = await db.execute(`
      SELECT topic, strength_score
      FROM user_progress
      WHERE user_id = ? AND strength_score >= 70
      ORDER BY strength_score DESC
      LIMIT 5
    `, [userId]);

    const [weaknesses] = await db.execute(`
      SELECT topic, strength_score
      FROM user_progress
      WHERE user_id = ? AND strength_score < 70
      ORDER BY strength_score ASC
      LIMIT 5
    `, [userId]);

    res.json({
      dashboard: {
        stats: stats[0],
        recentAttempts: recentAttempts,
        topicProgress: topicProgress,
        strengths: strengths,
        weaknesses: weaknesses
      }
    });

  } catch (error) {
    console.error('Get dashboard error:', error);
    res.status(500).json({ error: 'Failed to fetch dashboard data' });
  }
});

// Update progress after quiz completion
router.post('/update', authenticateToken, async (req, res) => {
  try {
    const { quizId, score, totalQuestions, topics } = req.body;

    if (!quizId || score === undefined || !totalQuestions) {
      return res.status(400).json({ error: 'Quiz ID, score, and total questions are required' });
    }

    const percentage = (score / totalQuestions) * 100;

    // Update progress for each topic
    if (topics && Array.isArray(topics)) {
      for (const topic of topics) {
        // Check if progress record exists
        const [existing] = await db.execute(
          'SELECT id, total_quizzes, average_score FROM user_progress WHERE user_id = ? AND topic = ?',
          [req.user.id, topic]
        );

        if (existing.length > 0) {
          // Update existing record
          const currentRecord = existing[0];
          const newTotalQuizzes = currentRecord.total_quizzes + 1;
          const newAverageScore = ((currentRecord.average_score * currentRecord.total_quizzes) + percentage) / newTotalQuizzes;
          
          // Calculate strength score (weighted average with recent performance having more weight)
          const strengthScore = (newAverageScore * 0.7) + (percentage * 0.3);

          await db.execute(
            'UPDATE user_progress SET total_quizzes = ?, average_score = ?, strength_score = ?, last_updated = CURRENT_TIMESTAMP WHERE id = ?',
            [newTotalQuizzes, newAverageScore, strengthScore, currentRecord.id]
          );
        } else {
          // Create new record
          await db.execute(
            'INSERT INTO user_progress (user_id, topic, strength_score, total_quizzes, average_score) VALUES (?, ?, ?, 1, ?)',
            [req.user.id, topic, percentage, percentage]
          );
        }
      }
    }

    res.json({ message: 'Progress updated successfully' });

  } catch (error) {
    console.error('Update progress error:', error);
    res.status(500).json({ error: 'Failed to update progress' });
  }
});

// Get detailed progress for a specific topic
router.get('/topic/:topic', authenticateToken, async (req, res) => {
  try {
    const topic = decodeURIComponent(req.params.topic);
    const userId = req.user.id;

    // Get topic progress
    const [topicData] = await db.execute(
      'SELECT * FROM user_progress WHERE user_id = ? AND topic = ?',
      [userId, topic]
    );

    if (topicData.length === 0) {
      return res.status(404).json({ error: 'Topic not found' });
    }

    // Get quiz attempts related to this topic
    const [attempts] = await db.execute(`
      SELECT 
        qa.id,
        qa.score,
        qa.total_questions,
        qa.completed_at,
        q.title as quiz_title,
        p.original_name as pdf_name
      FROM quiz_attempts qa
      JOIN quizzes q ON qa.quiz_id = q.id
      LEFT JOIN pdfs p ON q.pdf_id = p.id
      WHERE qa.user_id = ?
      ORDER BY qa.completed_at DESC
    `, [userId]);

    // Get chat sessions that might be related to this topic
    const [chatSessions] = await db.execute(`
      SELECT 
        cs.id,
        cs.title,
        cs.updated_at,
        COUNT(cm.id) as message_count
      FROM chat_sessions cs
      LEFT JOIN chat_messages cm ON cs.id = cm.session_id
      WHERE cs.user_id = ?
      GROUP BY cs.id
      ORDER BY cs.updated_at DESC
      LIMIT 10
    `, [userId]);

    res.json({
      topic: topicData[0],
      relatedAttempts: attempts,
      relatedChats: chatSessions
    });

  } catch (error) {
    console.error('Get topic progress error:', error);
    res.status(500).json({ error: 'Failed to fetch topic progress' });
  }
});

// Get learning analytics
router.get('/analytics', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const { period = '30' } = req.query; // days

    // Get quiz performance over time
    const [performanceData] = await db.execute(`
      SELECT 
        DATE(qa.completed_at) as date,
        COUNT(*) as attempts,
        AVG(qa.score / qa.total_questions * 100) as average_score
      FROM quiz_attempts qa
      WHERE qa.user_id = ? 
        AND qa.completed_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
      GROUP BY DATE(qa.completed_at)
      ORDER BY date ASC
    `, [userId, period]);

    // Get topic distribution
    const [topicDistribution] = await db.execute(`
      SELECT 
        topic,
        COUNT(*) as quiz_count,
        AVG(average_score) as avg_score
      FROM user_progress
      WHERE user_id = ?
      GROUP BY topic
      ORDER BY quiz_count DESC
    `, [userId]);

    // Get quiz type preferences
    const [quizTypeStats] = await db.execute(`
      SELECT 
        q.quiz_type,
        COUNT(*) as count,
        AVG(qa.score / qa.total_questions * 100) as avg_score
      FROM quiz_attempts qa
      JOIN quizzes q ON qa.quiz_id = q.id
      WHERE qa.user_id = ?
      GROUP BY q.quiz_type
    `, [userId]);

    // Get study streak
    const [streakData] = await db.execute(`
      SELECT 
        COUNT(DISTINCT DATE(completed_at)) as study_days
      FROM quiz_attempts
      WHERE user_id = ? 
        AND completed_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)
    `, [userId]);

    res.json({
      analytics: {
        performanceOverTime: performanceData,
        topicDistribution: topicDistribution,
        quizTypeStats: quizTypeStats,
        studyStreak: streakData[0].study_days
      }
    });

  } catch (error) {
    console.error('Get analytics error:', error);
    res.status(500).json({ error: 'Failed to fetch analytics' });
  }
});

// Reset progress for a topic
router.delete('/topic/:topic', authenticateToken, async (req, res) => {
  try {
    const topic = decodeURIComponent(req.params.topic);
    const userId = req.user.id;

    const [result] = await db.execute(
      'DELETE FROM user_progress WHERE user_id = ? AND topic = ?',
      [userId, topic]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Topic not found' });
    }

    res.json({ message: 'Topic progress reset successfully' });

  } catch (error) {
    console.error('Reset progress error:', error);
    res.status(500).json({ error: 'Failed to reset progress' });
  }
});

module.exports = router;
