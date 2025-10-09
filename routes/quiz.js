const express = require('express');
const OpenAI = require('openai');
const db = require('../config/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');

const router = express.Router();

// Initialize OpenAI
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// Generate quiz from PDF content
router.post('/generate', authenticateToken, async (req, res) => {
  try {
    const { pdfId, quizType, numQuestions = 5, difficulty = 'medium' } = req.body;

    if (!pdfId || !quizType) {
      return res.status(400).json({ error: 'PDF ID and quiz type are required' });
    }

    // Get PDF content
    const [pdfs] = await db.execute(
      'SELECT original_name FROM pdfs WHERE id = ? AND (user_id = ? OR is_seeded = TRUE)',
      [pdfId, req.user.id]
    );

    if (pdfs.length === 0) {
      return res.status(404).json({ error: 'PDF not found' });
    }

    // Get PDF chunks
    const [chunks] = await db.execute(
      'SELECT page_number, chunk_text FROM pdf_chunks WHERE pdf_id = ? ORDER BY page_number',
      [pdfId]
    );

    if (chunks.length === 0) {
      return res.status(400).json({ error: 'No content found in PDF' });
    }

    // Combine chunks for context
    const pdfContent = chunks.map(chunk => `Page ${chunk.page_number}: ${chunk.chunk_text}`).join('\n\n');
    const pdfName = pdfs[0].original_name;

    // Generate quiz based on type
    let prompt = '';
    let questions = [];

    switch (quizType) {
      case 'MCQ':
        prompt = `Generate ${numQuestions} multiple choice questions from the following PDF content. Each question should have 4 options (A, B, C, D) with only one correct answer. Include explanations for each answer.

PDF: ${pdfName}
Content: ${pdfContent.substring(0, 4000)} // Limit content for API

Format the response as JSON with this structure:
{
  "questions": [
    {
      "question": "Question text",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctAnswer": 0,
      "explanation": "Explanation of the correct answer"
    }
  ]
}`;
        break;

      case 'SAQ':
        prompt = `Generate ${numQuestions} short answer questions from the following PDF content. Each question should require a brief answer (1-2 sentences).

PDF: ${pdfName}
Content: ${pdfContent.substring(0, 4000)}

Format the response as JSON with this structure:
{
  "questions": [
    {
      "question": "Question text",
      "expectedAnswer": "Expected answer or key points",
      "explanation": "Additional explanation"
    }
  ]
}`;
        break;

      case 'LAQ':
        prompt = `Generate ${numQuestions} long answer questions from the following PDF content. Each question should require a detailed answer (2-3 paragraphs).

PDF: ${pdfName}
Content: ${pdfContent.substring(0, 4000)}

Format the response as JSON with this structure:
{
  "questions": [
    {
      "question": "Question text",
      "expectedAnswer": "Expected answer or key points",
      "explanation": "Additional explanation and context"
    }
  ]
}`;
        break;

      case 'MIXED':
        prompt = `Generate a mixed quiz with ${numQuestions} questions from the following PDF content. Include a mix of multiple choice, short answer, and long answer questions.

PDF: ${pdfName}
Content: ${pdfContent.substring(0, 4000)}

Format the response as JSON with this structure:
{
  "questions": [
    {
      "type": "MCQ|SAQ|LAQ",
      "question": "Question text",
      "options": ["Option A", "Option B", "Option C", "Option D"] // Only for MCQ
      "correctAnswer": 0, // Only for MCQ
      "expectedAnswer": "Expected answer", // For SAQ/LAQ
      "explanation": "Explanation"
    }
  ]
}`;
        break;

      default:
        return res.status(400).json({ error: 'Invalid quiz type' });
    }

    // Call OpenAI API
    const completion = await openai.chat.completions.create({
      model: "gpt-3.5-turbo",
      messages: [
        {
          role: "system",
          content: "You are an expert educational quiz generator. Generate high-quality questions that test understanding of the content. Always respond with valid JSON format."
        },
        {
          role: "user",
          content: prompt
        }
      ],
      temperature: 0.7,
      max_tokens: 2000
    });

    const response = completion.choices[0].message.content;
    const quizData = JSON.parse(response);

    // Save quiz to database
    const [result] = await db.execute(
      'INSERT INTO quizzes (user_id, pdf_id, title, description, quiz_type, questions) VALUES (?, ?, ?, ?, ?, ?)',
      [
        req.user.id,
        pdfId,
        `Quiz from ${pdfName}`,
        `${quizType} quiz with ${quizData.questions.length} questions`,
        quizType,
        JSON.stringify(quizData.questions)
      ]
    );

    res.json({
      message: 'Quiz generated successfully',
      quiz: {
        id: result.insertId,
        title: `Quiz from ${pdfName}`,
        type: quizType,
        questions: quizData.questions,
        totalQuestions: quizData.questions.length
      }
    });

  } catch (error) {
    console.error('Quiz generation error:', error);
    res.status(500).json({ error: 'Failed to generate quiz' });
  }
});

// Get user's quizzes
router.get('/my-quizzes', authenticateToken, async (req, res) => {
  try {
    const [quizzes] = await db.execute(
      `SELECT q.id, q.title, q.description, q.quiz_type, q.created_at, p.original_name as pdf_name
       FROM quizzes q
       LEFT JOIN pdfs p ON q.pdf_id = p.id
       WHERE q.user_id = ?
       ORDER BY q.created_at DESC`,
      [req.user.id]
    );

    res.json({ quizzes });
  } catch (error) {
    console.error('Get quizzes error:', error);
    res.status(500).json({ error: 'Failed to fetch quizzes' });
  }
});

// Get specific quiz
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const quizId = req.params.id;
    
    let query = `
      SELECT q.*, p.original_name as pdf_name
      FROM quizzes q
      LEFT JOIN pdfs p ON q.pdf_id = p.id
      WHERE q.id = ?
    `;
    let params = [quizId];

    if (!req.user) {
      // Non-authenticated users can only access quizzes from seeded PDFs
      query += ' AND (p.is_seeded = TRUE OR p.is_seeded IS NULL)';
    } else {
      // Authenticated users can access their own quizzes or quizzes from seeded PDFs
      query += ' AND (q.user_id = ? OR p.is_seeded = TRUE OR p.is_seeded IS NULL)';
      params.push(req.user.id);
    }

    const [quizzes] = await db.execute(query, params);

    if (quizzes.length === 0) {
      return res.status(404).json({ error: 'Quiz not found' });
    }

    const quiz = quizzes[0];
    quiz.questions = JSON.parse(quiz.questions);

    res.json({ quiz });
  } catch (error) {
    console.error('Get quiz error:', error);
    res.status(500).json({ error: 'Failed to fetch quiz' });
  }
});

// Submit quiz answers
router.post('/:id/submit', authenticateToken, async (req, res) => {
  try {
    const quizId = req.params.id;
    const { answers } = req.body;

    if (!answers || !Array.isArray(answers)) {
      return res.status(400).json({ error: 'Answers array is required' });
    }

    // Get quiz
    const [quizzes] = await db.execute(
      'SELECT questions FROM quizzes WHERE id = ? AND user_id = ?',
      [quizId, req.user.id]
    );

    if (quizzes.length === 0) {
      return res.status(404).json({ error: 'Quiz not found' });
    }

    const quiz = quizzes[0];
    const questions = JSON.parse(quiz.questions);

    // Calculate score
    let score = 0;
    const results = [];

    // Helper to normalize various correct answer formats to an index (0-3)
    const normalizeCorrectIndex = (raw, options = []) => {
      if (raw === null || raw === undefined) return undefined;
      if (typeof raw === 'number' && !Number.isNaN(raw)) return raw;
      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        // numeric string
        if (/^\d+$/.test(trimmed)) return parseInt(trimmed, 10);
        // single letter A-D
        if (/^[A-Da-d]$/.test(trimmed)) return trimmed.toUpperCase().charCodeAt(0) - 65;
        // patterns like "A.", "b)", "C-", "Option A"
        const letterMatch = trimmed.match(/([A-Da-d])(?=[\.|\)\-\s]|$)/);
        if (letterMatch) return letterMatch[1].toUpperCase().charCodeAt(0) - 65;
        // match exact option text
        if (Array.isArray(options) && options.length) {
          const normalized = (s) => s.replace(/^[A-Da-d][\.|\)\-]\s/, '').trim();
          const idx = options.findIndex((opt) => normalized(opt) === normalized(trimmed));
          if (idx !== -1) return idx;
        }
      }
      return undefined;
    };

    questions.forEach((question, index) => {
      const userAnswer = answers[index];
      let isCorrect = false;
      let explanation = question.explanation || '';

      if (question.type === 'MCQ' || (!question.type && question.options)) {
        // Multiple choice question
        const userIndex = typeof userAnswer === 'string' ? parseInt(userAnswer, 10) : userAnswer;
        const correctIndex = normalizeCorrectIndex(question.correctAnswer, question.options);
        isCorrect = userIndex === correctIndex;
        if (isCorrect) score++;

        results.push({
          questionIndex: index,
          question: question.question,
          userAnswerIndex: userIndex,
          userAnswerText: Array.isArray(question.options) && userIndex != null ? question.options[userIndex] : undefined,
          correctAnswerIndex: correctIndex,
          correctAnswerText: Array.isArray(question.options) && correctIndex != null ? question.options[correctIndex] : undefined,
          isCorrect: isCorrect,
          explanation: explanation
        });
      } else {
        // Short or long answer question
        // For now, we'll give partial credit for any answer
        // In a real implementation, you might use AI to evaluate answers
        isCorrect = userAnswer && userAnswer.trim().length > 0;
        if (isCorrect) score++;
        results.push({
          questionIndex: index,
          question: question.question,
          userAnswer: userAnswer,
          correctAnswer: question.expectedAnswer,
          isCorrect: isCorrect,
          explanation: explanation
        });
      }
    });

    // Save attempt
    const [attemptResult] = await db.execute(
      'INSERT INTO quiz_attempts (user_id, quiz_id, answers, score, total_questions) VALUES (?, ?, ?, ?, ?)',
      [req.user.id, quizId, JSON.stringify(answers), score, questions.length]
    );

    res.json({
      message: 'Quiz submitted successfully',
      attempt: {
        id: attemptResult.insertId,
        score: score,
        totalQuestions: questions.length,
        percentage: Math.round((score / questions.length) * 100),
        results: results
      }
    });

  } catch (error) {
    console.error('Quiz submission error:', error);
    res.status(500).json({ error: 'Failed to submit quiz' });
  }
});

// Get quiz attempts
router.get('/:id/attempts', authenticateToken, async (req, res) => {
  try {
    const quizId = req.params.id;

    const [attempts] = await db.execute(
      'SELECT * FROM quiz_attempts WHERE quiz_id = ? AND user_id = ? ORDER BY completed_at DESC',
      [quizId, req.user.id]
    );

    res.json({ attempts });
  } catch (error) {
    console.error('Get attempts error:', error);
    res.status(500).json({ error: 'Failed to fetch attempts' });
  }
});

// Delete quiz
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const quizId = req.params.id;

    const [result] = await db.execute(
      'DELETE FROM quizzes WHERE id = ? AND user_id = ?',
      [quizId, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Quiz not found' });
    }

    res.json({ message: 'Quiz deleted successfully' });
  } catch (error) {
    console.error('Delete quiz error:', error);
    res.status(500).json({ error: 'Failed to delete quiz' });
  }
});

module.exports = router;
