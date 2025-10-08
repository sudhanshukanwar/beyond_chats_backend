# Beyond Chats Backend

Express.js + MySQL backend server.

## Prerequisites
- Node.js 18+
- npm 9+
- MySQL server running locally

## Setup
```bash
npm install
```

## Environment Variables
Create a `.env` file in this folder with values like:
```bash
PORT=5000
DB_HOST=localhost
DB_USER=root
DB_PASSWORD=your_password
DB_NAME=beyond_chats
OPENAI_API_KEY=your_openai_key
JWT_SECRET=your_jwt_secret
```

## Database
- See `config/initDB.js` and `scripts/seedDB.js` for initialization and seeding.

## Development
```bash
npm run dev
```
Runs with nodemon at `http://localhost:5000`.

## Production
```bash
npm start
```

## API Routes
- Auth: `routes/auth.js`
- Chat: `routes/chat.js`
- PDFs: `routes/pdfs.js`
- Progress: `routes/progress.js`
- Quiz: `routes/quiz.js`
- YouTube: `routes/youtube.js`

## File Uploads
- Uploaded files stored under `uploads/` (ignored by git).

## Logging & Security
- `morgan` for request logs, `helmet` and `express-rate-limit` for basic hardening.
