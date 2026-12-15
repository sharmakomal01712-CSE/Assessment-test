const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const dotenv = require('dotenv');
const sqlite3 = require('sqlite3').verbose();
const nodemailer = require('nodemailer');
const { generateQuiz, normalizeLevel, normalizeDomain, CSE_DOMAINS } = require('./questionEngine');

// Load environment configuration
dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Block direct HTTP access to private backend, env, log, and database files
app.use((req, res, next) => {
  const reqPath = (req.path || '').toLowerCase();
  const blockedExact = [
    '/.env',
    '/.env.example',
    '/database.sqlite',
    '/notifications.log',
    '/server.js',
    '/questionengine.js',
    '/package.json',
    '/package-lock.json',
  ];
  if (blockedExact.includes(reqPath) || reqPath.startsWith('/questions/') || reqPath.startsWith('/.git')) {
    return res.status(403).json({ success: false, message: 'Access denied.' });
  }
  next();
});

// Serve frontend static files
app.use(express.static(__dirname));

// ==========================================
// 1. DATABASE SETUP (SQLite) & MIGRATION
// ==========================================
const dbPath = path.join(__dirname, 'database.sqlite');
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('❌ Error connecting to SQLite database:', err.message);
  } else {
    console.log('✅ SQLite Database connected at:', dbPath);
  }
});

function ensureColumn(tableName, columnName, columnDef) {
  db.all(`PRAGMA table_info(${tableName})`, [], (err, columns) => {
    if (err || !Array.isArray(columns)) return;
    const exists = columns.some((col) => col.name === columnName);
    if (!exists) {
      db.run(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`, (alterErr) => {
        if (alterErr) {
          console.error(`❌ Error adding ${columnName} to ${tableName}:`, alterErr.message);
        } else {
          console.log(`✅ Migrated ${tableName}: added column "${columnName}"`);
        }
      });
    }
  });
}

db.serialize(() => {
  db.run(
    `
    CREATE TABLE IF NOT EXISTS registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      field TEXT DEFAULT 'Core CS & DSA',
      skill_level TEXT NOT NULL,
      career_goal TEXT,
      preparation TEXT,
      score INTEGER DEFAULT NULL,
      total_questions INTEGER DEFAULT 30,
      percentage REAL DEFAULT NULL,
      topic_breakdown TEXT DEFAULT NULL,
      time_taken_seconds INTEGER DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,
    (err) => {
      if (err) {
        console.error('❌ Error initializing registrations table:', err.message);
      } else {
        console.log('✅ "registrations" table ready.');
        ensureColumn('registrations', 'field', "TEXT DEFAULT 'Core CS & DSA'");
        ensureColumn('registrations', 'total_questions', 'INTEGER DEFAULT 30');
        ensureColumn('registrations', 'percentage', 'REAL DEFAULT NULL');
        ensureColumn('registrations', 'topic_breakdown', 'TEXT DEFAULT NULL');
        ensureColumn('registrations', 'time_taken_seconds', 'INTEGER DEFAULT NULL');
      }
    }
  );

  db.run(
    `
    CREATE TABLE IF NOT EXISTS quiz_sessions (
      session_id TEXT PRIMARY KEY,
      registration_id INTEGER DEFAULT NULL,
      student_name TEXT DEFAULT '',
      student_email TEXT DEFAULT '',
      field TEXT DEFAULT 'Core CS & DSA',
      skill_level TEXT NOT NULL,
      career_goal TEXT DEFAULT '',
      questions_json TEXT NOT NULL,
      answers_json TEXT DEFAULT NULL,
      score INTEGER DEFAULT NULL,
      total_questions INTEGER NOT NULL,
      percentage REAL DEFAULT NULL,
      topic_breakdown TEXT DEFAULT NULL,
      time_taken_seconds INTEGER DEFAULT NULL,
      submitted INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,
    (err) => {
      if (err) console.error('❌ Error initializing quiz_sessions table:', err.message);
      else {
        console.log('✅ "quiz_sessions" table ready.');
        ensureColumn('quiz_sessions', 'field', "TEXT DEFAULT 'Core CS & DSA'");
        ensureColumn('quiz_sessions', 'student_name', "TEXT DEFAULT ''");
        ensureColumn('quiz_sessions', 'student_email', "TEXT DEFAULT ''");
      }
    }
  );

  db.run(
    `
    CREATE TABLE IF NOT EXISTS contact_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      subject TEXT DEFAULT 'General Inquiry',
      message TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,
    (err) => {
      if (err) console.error('❌ Error initializing contact_messages table:', err.message);
      else console.log('✅ "contact_messages" table ready.');
    }
  );
});

// ==========================================
// 2. HELPERS & EMAIL NOTIFICATION
// ==========================================
function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function getTransporter() {
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  if (!smtpUser || !smtpPass) return null;

  const port = Number(process.env.SMTP_PORT) || 465;
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;

  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port,
    secure,
    auth: {
      user: smtpUser,
      pass: smtpPass,
    },
  });
}

async function sendNotificationEmail(candidate) {
  const adminEmail = process.env.ADMIN_EMAIL || 'internignite@gmail.com';
  const registrationTime = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

  const logMessage = `[${registrationTime}] New Student Enrolled (Not Attempted Test Yet):
Name: ${candidate.name}
Email: ${candidate.email}
Field & Level: ${candidate.skills}
Career Goal: ${candidate.goal || 'N/A'}
Preparation: ${candidate.preparation || 'N/A'}
--------------------------------------------------\n`;

  const logFilePath = path.join(__dirname, 'notifications.log');
  fs.appendFileSync(logFilePath, logMessage);

  const transporter = getTransporter();
  if (!transporter) {
    console.log('⚠️ Email notification skipped: SMTP_USER or SMTP_PASS not configured in .env');
    return { sent: false, reason: 'SMTP not configured in .env' };
  }

  try {
    const mailOptions = {
      from: `"Intern Ignite" <${process.env.SMTP_USER}>`,
      to: adminEmail,
      subject: `🔔 New Student Registered: ${candidate.name} (${candidate.skills})`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 640px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 10px; background-color: #ffffff;">
          <div style="background: linear-gradient(90deg, #1e1b4b, #4338ca); padding: 15px; border-radius: 8px; text-align: center; color: white;">
            <h2 style="margin: 0;">🔥 Intern Ignite</h2>
            <p style="margin: 5px 0 0; font-size: 14px;">New Student Registration Alert</p>
          </div>
          <h3 style="color: #1e1b4b; margin-top: 20px;">🎉 New Student Applied for Assessment</h3>
          <table style="width: 100%; border-collapse: collapse; margin-top: 15px; font-size: 14px;">
            <tr style="background-color: #f3f4f6;">
              <td style="padding: 10px; font-weight: bold; border: 1px solid #e5e7eb; width: 35%;">Full Name:</td>
              <td style="padding: 10px; border: 1px solid #e5e7eb;">${escapeHtml(candidate.name)}</td>
            </tr>
            <tr>
              <td style="padding: 10px; font-weight: bold; border: 1px solid #e5e7eb;">Email Address:</td>
              <td style="padding: 10px; border: 1px solid #e5e7eb;">${escapeHtml(candidate.email)}</td>
            </tr>
            <tr style="background-color: #f3f4f6;">
              <td style="padding: 10px; font-weight: bold; border: 1px solid #e5e7eb;">Field &amp; Level:</td>
              <td style="padding: 10px; border: 1px solid #e5e7eb;"><strong>${escapeHtml(candidate.skills)}</strong></td>
            </tr>
            <tr>
              <td style="padding: 10px; font-weight: bold; border: 1px solid #e5e7eb;">Career Goal:</td>
              <td style="padding: 10px; border: 1px solid #e5e7eb;">${escapeHtml(candidate.goal || 'Not specified')}</td>
            </tr>
            <tr style="background-color: #f3f4f6;">
              <td style="padding: 10px; font-weight: bold; border: 1px solid #e5e7eb;">Preparation:</td>
              <td style="padding: 10px; border: 1px solid #e5e7eb;">${escapeHtml(candidate.preparation || 'Not specified')}</td>
            </tr>
            <tr>
              <td style="padding: 10px; font-weight: bold; border: 1px solid #e5e7eb;">Test Status:</td>
              <td style="padding: 10px; border: 1px solid #e5e7eb;">Registered (Quiz Started / Pending Completion)</td>
            </tr>
            <tr style="background-color: #f3f4f6;">
              <td style="padding: 10px; font-weight: bold; border: 1px solid #e5e7eb;">Registration Time:</td>
              <td style="padding: 10px; border: 1px solid #e5e7eb;">${registrationTime}</td>
            </tr>
          </table>
        </div>
      `,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log('✅ Registration notification email sent to', adminEmail, info.messageId);
    return { sent: true, messageId: info.messageId };
  } catch (error) {
    console.error('❌ Failed to send notification email:', error.message);
    return { sent: false, error: error.message };
  }
}

async function sendScoreNotificationEmail(report) {
  const adminEmail = process.env.ADMIN_EMAIL || 'internignite@gmail.com';
  const completedTime = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

  const mistakes = Array.isArray(report.review) ? report.review.filter((r) => !r.isCorrect) : [];
  const weakTopics = Array.isArray(report.topicBreakdown)
    ? report.topicBreakdown.filter((t) => t.accuracy < 75).map((t) => `${t.topic} (${t.correct}/${t.total} = ${t.accuracy}%)`)
    : [];

  const mistakeLines = mistakes.length
    ? mistakes
        .map((m) => {
          const uText = m.userAnswer ? `${m.userAnswer}. ${m.options[m.userAnswer] || ''}` : 'Not Answered';
          const cText = `${m.correctAnswer}. ${m.options[m.correctAnswer] || ''}`;
          return `  - [Q${m.number} | ${m.topic}] ${m.q}\n    Student Answered: ${uText}\n    Correct Answer:   ${cText}`;
        })
        .join('\n')
    : '  None (100% Perfect Score!)';

  const logEntry = `[${completedTime}] Assessment Completed & Result Stored:
Student: ${report.name || 'Candidate'} (${report.email || 'N/A'})
CSE Field: ${report.field} | Skill Level: ${report.level}
Score: ${report.score} / ${report.totalQuestions} (${report.percentage}%) - ${report.status}
Total Mistakes: ${mistakes.length}
Weak Topics: ${weakTopics.length ? weakTopics.join(', ') : 'None'}
Mistakes Detail:
${mistakeLines}
--------------------------------------------------\n`;

  const logFilePath = path.join(__dirname, 'notifications.log');
  fs.appendFileSync(logFilePath, logEntry);

  const transporter = getTransporter();
  if (!transporter) return { sent: false, reason: 'SMTP not configured' };

  const mistakesHtmlRows = mistakes.length
    ? mistakes
        .map((m) => {
          const uText = m.userAnswer ? `${m.userAnswer}. ${m.options[m.userAnswer] || ''}` : 'Not Answered';
          const cText = `${m.correctAnswer}. ${m.options[m.correctAnswer] || ''}`;
          return `
            <tr>
              <td style="padding:8px; border:1px solid #e5e7eb; vertical-align:top;"><strong>Q${m.number}</strong><br><span style="font-size:11px; color:#6b7280;">${escapeHtml(m.topic)}</span></td>
              <td style="padding:8px; border:1px solid #e5e7eb; vertical-align:top;">${escapeHtml(m.q)}</td>
              <td style="padding:8px; border:1px solid #e5e7eb; vertical-align:top; color:#b91c1c;">${escapeHtml(uText)}</td>
              <td style="padding:8px; border:1px solid #e5e7eb; vertical-align:top; color:#047857;"><strong>${escapeHtml(cText)}</strong></td>
            </tr>
          `;
        })
        .join('')
    : '<tr><td colspan="4" style="padding:10px; border:1px solid #e5e7eb; text-align:center; color:#047857;">🎉 Zero Mistakes (100% Score)!</td></tr>';

  try {
    await transporter.sendMail({
      from: `"Intern Ignite" <${process.env.SMTP_USER}>`,
      to: adminEmail,
      subject: `📊 Test Completed: ${report.name || report.email || 'Candidate'} — ${report.score}/${report.totalQuestions} (${report.field} - ${report.level})`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 720px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 10px; background:#ffffff;">
          <div style="background: linear-gradient(90deg, #1e1b4b, #4338ca); padding: 14px; border-radius: 8px; text-align: center; color: white;">
            <h2 style="margin: 0;">🔥 Intern Ignite — Complete Student Assessment Report</h2>
          </div>
          <table style="width: 100%; border-collapse: collapse; margin-top: 15px; font-size: 14px;">
            <tr><td style="padding: 8px; font-weight: bold; border: 1px solid #e5e7eb; width: 30%;">Student:</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${escapeHtml(report.name || 'Candidate')} (${escapeHtml(report.email || 'N/A')})</td></tr>
            <tr><td style="padding: 8px; font-weight: bold; border: 1px solid #e5e7eb;">CSE Field:</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${escapeHtml(report.field)}</td></tr>
            <tr><td style="padding: 8px; font-weight: bold; border: 1px solid #e5e7eb;">Skill Level:</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${escapeHtml(report.level)}</td></tr>
            <tr><td style="padding: 8px; font-weight: bold; border: 1px solid #e5e7eb;">Score &amp; Accuracy:</td><td style="padding: 8px; border: 1px solid #e5e7eb;"><strong>${report.score} / ${report.totalQuestions} (${report.percentage}%)</strong></td></tr>
            <tr><td style="padding: 8px; font-weight: bold; border: 1px solid #e5e7eb;">Mistakes Count:</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${mistakes.length}</td></tr>
            <tr><td style="padding: 8px; font-weight: bold; border: 1px solid #e5e7eb;">Weak Topics (&lt;75%):</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${escapeHtml(weakTopics.length ? weakTopics.join(', ') : 'None')}</td></tr>
            <tr><td style="padding: 8px; font-weight: bold; border: 1px solid #e5e7eb;">Readiness Status:</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${escapeHtml(report.status)}</td></tr>
            <tr><td style="padding: 8px; font-weight: bold; border: 1px solid #e5e7eb;">Completed At:</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${completedTime}</td></tr>
          </table>

          <h3 style="color:#1e1b4b; margin-top:22px; margin-bottom:10px;">❌ Mistakes Breakdown (${mistakes.length})</h3>
          <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
            <thead>
              <tr style="background:#f3f4f6;">
                <th style="padding:8px; border:1px solid #e5e7eb; text-align:left;">Q# / Topic</th>
                <th style="padding:8px; border:1px solid #e5e7eb; text-align:left;">Question</th>
                <th style="padding:8px; border:1px solid #e5e7eb; text-align:left;">Student Answer</th>
                <th style="padding:8px; border:1px solid #e5e7eb; text-align:left;">Correct Answer</th>
              </tr>
            </thead>
            <tbody>${mistakesHtmlRows}</tbody>
          </table>
        </div>
      `,
    });
    return { sent: true };
  } catch (err) {
    console.error('❌ Failed to send score notification email:', err.message);
    return { sent: false, error: err.message };
  }
}

async function sendContactNotificationEmail(contact) {
  const adminEmail = process.env.ADMIN_EMAIL || 'internignite@gmail.com';
  const transporter = getTransporter();
  if (!transporter) return { sent: false, reason: 'SMTP not configured' };

  try {
    await transporter.sendMail({
      from: `"Intern Ignite" <${process.env.SMTP_USER}>`,
      to: adminEmail,
      subject: `📩 New Contact Inquiry: ${contact.subject} (${contact.name})`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 10px;">
          <h2 style="color:#1e1b4b;">📩 New Contact Message</h2>
          <p><strong>Name:</strong> ${escapeHtml(contact.name)}</p>
          <p><strong>Email:</strong> ${escapeHtml(contact.email)}</p>
          <p><strong>Subject:</strong> ${escapeHtml(contact.subject)}</p>
          <p><strong>Message:</strong></p>
          <div style="padding:12px; background:#f3f4f6; border-radius:8px; white-space:pre-wrap;">${escapeHtml(contact.message)}</div>
        </div>
      `,
    });
    return { sent: true };
  } catch (err) {
    console.error('❌ Failed to send contact notification email:', err.message);
    return { sent: false, error: err.message };
  }
}

// ==========================================
// 2B. ADMIN AUTHENTICATION HELPERS
// ==========================================
const ADMIN_COOKIE_NAME = 'ii_admin_session';
const ADMIN_SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours
const FALLBACK_ADMIN_SECRET = crypto.randomBytes(32).toString('hex');

function getAdminConfig() {
  return {
    email: (process.env.ADMIN_EMAIL || 'internignite@gmail.com').trim().toLowerCase(),
    password: process.env.ADMIN_PASSWORD || '',
    secret: process.env.ADMIN_SECRET || FALLBACK_ADMIN_SECRET,
  };
}

function safeEqualStrings(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    out[k] = v;
  });
  return out;
}

function signAdminToken(email) {
  const { secret } = getAdminConfig();
  const payload = Buffer.from(
    JSON.stringify({ email, exp: Date.now() + ADMIN_SESSION_TTL_MS })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;

  const { secret, email: adminEmail } = getAdminConfig();
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeEqualStrings(sig, expectedSig)) return null;

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!decoded || !decoded.email || Date.now() > Number(decoded.exp || 0)) return null;
    if (decoded.email.toLowerCase() !== adminEmail) return null;
    return decoded;
  } catch {
    return null;
  }
}

function getAuthenticatedAdmin(req) {
  const cookies = parseCookies(req);
  const bearer = (req.headers.authorization || '').startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : '';
  const token = cookies[ADMIN_COOKIE_NAME] || bearer;
  return verifyAdminToken(token);
}

function requireAdmin(req, res, next) {
  const admin = getAuthenticatedAdmin(req);
  if (!admin) {
    return res.status(401).json({ success: false, message: 'Admin authentication required.' });
  }
  req.admin = admin;
  next();
}

function getReadinessEvaluation(percentage, level) {
  if (percentage >= 75) {
    return {
      status: 'Internship Ready',
      badge: 'excellent',
      message: `Outstanding! You demonstrated strong mastery at the ${level} level and are well prepared for technical internship interviews.`,
    };
  }
  if (percentage >= 50) {
    return {
      status: 'Almost Ready',
      badge: 'good',
      message: `Good progress at the ${level} level! Closing a few topic gaps below will boost your internship readiness significantly.`,
    };
  }
  return {
    status: 'Needs Practice',
    badge: 'practice',
    message: `Keep building momentum! Review the explanations below and focus on the highlighted foundational topics before your next attempt.`,
  };
}

const TOPIC_RECOMMENDATIONS = {
  'HTML & Web Basics': 'Revise semantic HTML5 tags, form accessibility attributes (label/alt), and document structure.',
  'CSS Basics': 'Practice Box Model spacing (margin vs padding), ID vs class selectors, and typography rules.',
  'CSS & Layout': 'Review Flexbox axes, CSS Grid tracks, specificity tuples, and box-sizing: border-box.',
  'CSS & Architecture': 'Study flex-grow math, GPU compositor animations, and Core Web Vitals optimization.',
  'JavaScript Basics': 'Dry-run basic array indexing, string slicing, modulo math, and + coercion rules.',
  'JavaScript & ES6': 'Practice .map(), .filter(), .reduce(), destructuring, === vs ==, and Promises/async-await.',
  'JS Runtime & Internals': 'Trace microtask vs macrotask queues in the Event Loop, closures, WeakMap, and prototypes.',
  'Programming Logic': 'Write step-by-step variable trace tables for loops, conditionals, and boolean operators.',
  'Databases & SQL': 'Practice SELECT/WHERE filtering, GROUP BY vs HAVING, JOIN types, and ACID properties.',
  'SQL for Analytics': 'Practice COUNT, SUM, DISTINCT, ORDER BY, and conditional filtering queries.',
  'SQL Aggregations': 'Review HAVING vs WHERE, CTEs (WITH), LEFT JOINs, and NULL-safe COUNT(col).',
  'SQL Window Functions': 'Practice ROW_NUMBER(), RANK(), DENSE_RANK(), LAG(), and rolling window frames.',
  'Python & Pandas': 'Practice DataFrame indexing, groupby aggregations, pd.merge(), and vectorized NumPy operations.',
  'Descriptive Statistics': 'Review mean, median, mode, quartiles, and matching charts to data questions.',
  'Statistical Spread': 'Study variance, IQR, Pearson correlation, skewness, and Tukey outlier detection.',
  'Hypothesis Testing': 'Review p-values, alpha thresholds, statistical power, and Simpson’s Paradox.',
  'Data Visualization': 'Focus on choosing effective visualizations (Line, Bar, Scatter, Box Plot, Heatmap).',
  'Data Cleaning': 'Practice profiling missing values, deduplication, and outlier handling.',
  'A/B Testing & KPIs': 'Practice conversion lift, churn, cohort retention, and randomized test design.',
  'AI Search Basics': 'Trace BFS (Queue), DFS (Stack), branching factor node counts, and heuristics.',
  'Heuristic Search': 'Practice A* f(n)=g(n)+h(n), admissible vs consistent heuristics, and local search.',
  'Game Playing & Adversarial AI': 'Trace 2-ply Minimax trees and Alpha-Beta pruning cutoffs by hand.',
  'Natural Language Processing': 'Review tokenization, n-grams, TF-IDF, lemmatization, and dense word embeddings.',
  'LLMs & Generative AI': 'Study RAG architecture, Vector DBs, few-shot prompting, and prompt injection defense.',
  'LLMs & Transformers': 'Study scaled dot-product attention, multi-head d_k math, positional encodings, and KV caching.',
  'Supervised Learning': 'Practice Linear vs Logistic Regression, KNN, Decision Trees, and train/test splitting.',
  'Model Evaluation': 'Review Confusion Matrix (TP/TN/FP/FN), Accuracy, and Overfitting vs Underfitting.',
  'Classification Metrics': 'Practice Precision, Recall, F1-Score, and ROC-AUC vs PR-AUC trade-offs.',
  'Optimization': 'Practice Gradient Descent step math (w - eta*grad), Adam/AdamW, and mixed precision.',
  'Deep Learning': 'Review ReLU vs Sigmoid, Dropout, Residual skip connections, BatchNorm/LayerNorm, and parameter counts.',
  'Ensemble Methods': 'Compare Bagging (Random Forest) vs Boosting (XGBoost/LightGBM).',
  'QA & Test Automation': 'Practice Testing Pyramid, Page Object Model, explicit waits, mocking, and Playwright/Pytest.',
  'Docker & Containers': 'Review Dockerfile layer caching, port mapping (-p), volumes, and multi-stage builds.',
  'CI/CD & Release Engineering': 'Study GitHub Actions workflows, Blue-Green vs Canary releases, and GitOps.',
  'Linux & Shell Scripting': 'Practice ls, grep, chmod, lsof/ss port checks, bash && chaining, and exit codes.',
  'Networking Ports & Protocols': 'Memorize standard ports (80, 443, 22, 53, 25/587), TCP vs UDP, and OSI layers.',
  'Application Security': 'Review SQL Injection parameterization, XSS, CSRF, and HttpOnly/Secure cookie flags.',
  'OWASP & Web Security': 'Study SSRF, BOLA/IDOR, HSTS, CSP, PKCE, and constant-time comparison.',
  'Mobile Foundations': 'Review Kotlin/Swift/Dart fundamentals, SQLite storage, permissions, and UI thread safety.',
  'Activity & App Lifecycle': 'Trace Android Activity lifecycle callbacks, ViewModel retention, and WorkManager.',
  'DSA & Complexity': 'Analyze loop Big-O complexity, Binary Search, Hash Maps, Heaps, LRU Cache, and graphs.',
  'Algorithms': 'Practice Two-Pointer, Sliding Window, Prefix Sums, Cycle Detection, and shortest paths.',
  'Operating Systems': 'Review Process vs Thread, Deadlock conditions, Virtual Memory paging, and Mutex/Semaphore.',
  'System Design': 'Study caching latency math, Token Bucket rate limiting, consistent hashing, and CAP theorem.',
};

function getMistakeRecommendation(topic, explanation) {
  const baseTip =
    TOPIC_RECOMMENDATIONS[topic] ||
    `Review core concepts and practice targeted exercises under "${topic}".`;
  return explanation ? `${baseTip} Key takeaway: ${explanation}` : baseTip;
}

// ==========================================
// 3. API ROUTES
// ==========================================

app.get('/api/health', (req, res) => {
  res.json({ success: true, status: 'ok', service: 'Intern Ignite', timestamp: new Date().toISOString() });
});

app.get('/api/domains', (req, res) => {
  res.json({ success: true, domains: CSE_DOMAINS });
});

// Register candidate and send notification
app.post('/api/register', (req, res) => {
  const { name, email, field, skills, goal, preparation } = req.body;

  if (!name || !email || !skills) {
    return res.status(400).json({ success: false, message: 'Name, email, and skill level are required.' });
  }

  const normalizedLevel = normalizeLevel(skills);
  const resolvedField = normalizeDomain(field || goal || 'Core CS & DSA');
  const displayGoal = (goal || '').trim() || resolvedField;

  const query = `
    INSERT INTO registrations (name, email, field, skill_level, career_goal, preparation, total_questions)
    VALUES (?, ?, ?, ?, ?, ?, 30)
  `;

  db.run(
    query,
    [name.trim(), email.trim(), resolvedField, normalizedLevel, displayGoal, (preparation || '').trim()],
    function (err) {
      if (err) {
        console.error('❌ Database insertion error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to save registration.' });
      }

      const candidateId = this.lastID;
      console.log(
        `✅ Candidate registered [ID: ${candidateId}]: ${name} (${email}) - Field: ${resolvedField}, Level: ${normalizedLevel}`
      );

      sendNotificationEmail({
        id: candidateId,
        name,
        email,
        skills: `${resolvedField} - ${normalizedLevel}`,
        goal: displayGoal,
        preparation,
      }).catch((e) => console.error('Email error:', e));

      res.status(201).json({
        success: true,
        message: 'Registration saved successfully!',
        registrationId: candidateId,
        field: resolvedField,
        skillLevel: normalizedLevel,
      });
    }
  );
});

// Dynamically prepare a 30+ question field- & level-specific quiz session
app.post('/api/quiz/generate', (req, res) => {
  const { level, field, careerGoal, registrationId, studentName, studentEmail, count, excludeIds } = req.body || {};
  const questionCount = Math.max(30, Math.min(50, Number(count) || 30));

  const generated = generateQuiz({
    level: level || 'Beginner',
    field: field || careerGoal || '',
    careerGoal: careerGoal || '',
    count: questionCount,
    excludeIds: Array.isArray(excludeIds) ? excludeIds : [],
  });

  const insertQuery = `
    INSERT INTO quiz_sessions (session_id, registration_id, student_name, student_email, field, skill_level, career_goal, questions_json, total_questions)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  db.run(
    insertQuery,
    [
      generated.sessionId,
      registrationId ? Number(registrationId) : null,
      (studentName || '').trim(),
      (studentEmail || '').trim().toLowerCase(),
      generated.field,
      generated.level,
      (careerGoal || generated.field).trim(),
      JSON.stringify(generated.questions),
      generated.totalQuestions,
    ],
    (err) => {
      if (err) {
        console.error('❌ Failed to store quiz session:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to initialize quiz session.' });
      }

      // Strip correct answers and explanations before sending to client
      const publicQuestions = generated.questions.map((q) => ({
        number: q.number,
        id: q.id,
        topic: q.topic,
        q: q.q,
        options: q.options,
      }));

      console.log(
        `🧠 Prepared ${generated.totalQuestions} "${generated.field}" (${generated.level}) questions [Session: ${generated.sessionId}]`
      );

      res.json({
        success: true,
        sessionId: generated.sessionId,
        field: generated.field,
        level: generated.level,
        totalQuestions: generated.totalQuestions,
        generatedAt: generated.generatedAt,
        questions: publicQuestions,
      });
    }
  );
});

// Grade submitted quiz answers server-side & save detailed analytics
app.post('/api/quiz/submit', (req, res) => {
  const { sessionId, registrationId, studentName, email, answers, timeTakenSeconds } = req.body || {};

  if (!sessionId || !answers || typeof answers !== 'object') {
    return res.status(400).json({ success: false, message: 'sessionId and answers are required.' });
  }

  db.get('SELECT * FROM quiz_sessions WHERE session_id = ?', [sessionId], (err, session) => {
    if (err) {
      console.error('❌ Error loading quiz session:', err.message);
      return res.status(500).json({ success: false, message: 'Database error while grading quiz.' });
    }
    if (!session) {
      return res.status(404).json({ success: false, message: 'Quiz session not found.' });
    }

    let questions;
    try {
      questions = JSON.parse(session.questions_json);
    } catch (parseErr) {
      return res.status(500).json({ success: false, message: 'Corrupted quiz session data.' });
    }

    let score = 0;
    const topicStats = {};
    const review = questions.map((q) => {
      const key = `q${q.number}`;
      const userAnswer = answers[key] || answers[q.id] || null;
      const isCorrect = userAnswer === q.ans;
      if (isCorrect) score++;

      if (!topicStats[q.topic]) {
        topicStats[q.topic] = { topic: q.topic, correct: 0, total: 0 };
      }
      topicStats[q.topic].total += 1;
      if (isCorrect) topicStats[q.topic].correct += 1;

      return {
        number: q.number,
        id: q.id,
        topic: q.topic,
        q: q.q,
        options: q.options,
        userAnswer,
        correctAnswer: q.ans,
        isCorrect,
        explanation: q.explanation || '',
        recommendation: isCorrect ? '' : getMistakeRecommendation(q.topic, q.explanation || ''),
      };
    });

    const totalQuestions = questions.length;
    const percentage = Number(((score / totalQuestions) * 100).toFixed(1));
    const topicBreakdown = Object.values(topicStats).map((t) => ({
      ...t,
      accuracy: Math.round((t.correct / t.total) * 100),
      recommendation: getMistakeRecommendation(t.topic, ''),
    }));
    const evaluation = getReadinessEvaluation(percentage, session.skill_level);
    const duration = Number(timeTakenSeconds) || 0;
    const cleanEmail = (email || session.student_email || '').trim().toLowerCase();
    const cleanName = (studentName || session.student_name || '').trim();

    // Update quiz_sessions
    db.run(
      `
      UPDATE quiz_sessions
      SET answers_json = ?, score = ?, percentage = ?, topic_breakdown = ?, time_taken_seconds = ?,
          student_email = COALESCE(NULLIF(?, ''), student_email),
          student_name = COALESCE(NULLIF(?, ''), student_name),
          submitted = 1
      WHERE session_id = ?
      `,
      [JSON.stringify(answers), score, percentage, JSON.stringify(topicBreakdown), duration, cleanEmail, cleanName, sessionId],
      (updateErr) => {
        if (updateErr) console.error('❌ Error updating quiz_sessions:', updateErr.message);
      }
    );

    // Update candidate registration record
    const targetRegId = registrationId || session.registration_id;
    if (targetRegId) {
      db.run(
        `
        UPDATE registrations
        SET score = ?, total_questions = ?, percentage = ?, topic_breakdown = ?, time_taken_seconds = ?
        WHERE id = ?
        `,
        [score, totalQuestions, percentage, JSON.stringify(topicBreakdown), duration, Number(targetRegId)],
        (regErr) => {
          if (regErr) console.error('❌ Error updating registration by ID:', regErr.message);
        }
      );
    } else if (cleanEmail) {
      db.run(
        `
        UPDATE registrations
        SET score = ?, total_questions = ?, percentage = ?, topic_breakdown = ?, time_taken_seconds = ?
        WHERE id = (SELECT id FROM registrations WHERE LOWER(email) = LOWER(?) ORDER BY id DESC LIMIT 1)
        `,
        [score, totalQuestions, percentage, JSON.stringify(topicBreakdown), duration, cleanEmail],
        (regErr) => {
          if (regErr) console.error('❌ Error updating registration by email:', regErr.message);
        }
      );
    }

    console.log(
      `✅ Quiz graded [${sessionId}]: ${score} / ${totalQuestions} (${percentage}%) - ${session.field || 'Core CS & DSA'} (${session.skill_level})`
    );

    sendScoreNotificationEmail({
      name: cleanName,
      email: cleanEmail,
      field: session.field || session.career_goal || 'Core CS & DSA',
      level: session.skill_level,
      score,
      totalQuestions,
      percentage,
      status: evaluation.status,
      topicBreakdown,
      review,
    }).catch((e) => console.error('Score email error:', e));

    res.json({
      success: true,
      sessionId,
      studentName: cleanName,
      studentEmail: cleanEmail,
      field: session.field || session.career_goal || 'Core CS & DSA',
      level: session.skill_level,
      careerGoal: session.career_goal,
      score,
      totalQuestions,
      percentage,
      timeTakenSeconds: duration,
      evaluation,
      topicBreakdown,
      review,
      createdAt: session.created_at,
    });
  });
});

// Retrieve saved quiz result by sessionId
app.get('/api/quiz/result/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  db.get(
    `
    SELECT qs.*, r.name AS reg_name, r.email AS reg_email
    FROM quiz_sessions qs
    LEFT JOIN registrations r ON qs.registration_id = r.id
    WHERE qs.session_id = ?
    `,
    [sessionId],
    (err, session) => {
      if (err) return res.status(500).json({ success: false, message: 'Failed to load result.' });
      if (!session || !session.submitted) {
        return res.status(404).json({ success: false, message: 'Completed quiz result not found.' });
      }

      const questions = JSON.parse(session.questions_json || '[]');
      const answers = JSON.parse(session.answers_json || '{}');
      const rawTopics = JSON.parse(session.topic_breakdown || '[]');
      const topicBreakdown = rawTopics.map((t) => ({
        ...t,
        recommendation: t.recommendation || getMistakeRecommendation(t.topic, ''),
      }));
      const evaluation = getReadinessEvaluation(session.percentage || 0, session.skill_level);

      const review = questions.map((q) => {
        const userAnswer = answers[`q${q.number}`] || answers[q.id] || null;
        const isCorrect = userAnswer === q.ans;
        return {
          number: q.number,
          id: q.id,
          topic: q.topic,
          q: q.q,
          options: q.options,
          userAnswer,
          correctAnswer: q.ans,
          isCorrect,
          explanation: q.explanation || '',
          recommendation: isCorrect ? '' : getMistakeRecommendation(q.topic, q.explanation || ''),
        };
      });

      res.json({
        success: true,
        sessionId: session.session_id,
        studentName: session.student_name || session.reg_name || '',
        studentEmail: session.student_email || session.reg_email || '',
        field: session.field || session.career_goal || 'Core CS & DSA',
        level: session.skill_level,
        careerGoal: session.career_goal,
        score: session.score,
        totalQuestions: session.total_questions,
        percentage: session.percentage,
        timeTakenSeconds: session.time_taken_seconds || 0,
        evaluation,
        topicBreakdown,
        review,
        createdAt: session.created_at,
      });
    }
  );
});

// Student Profile & Full Assessment History (lookup by email)
app.get('/api/student/history', (req, res) => {
  const rawEmail = String(req.query.email || '').trim().toLowerCase();
  if (!rawEmail) {
    return res.status(400).json({ success: false, message: 'Email query parameter is required.' });
  }

  db.get(
    'SELECT id, name, email, field, skill_level, career_goal, preparation, created_at FROM registrations WHERE LOWER(email) = ? ORDER BY id DESC LIMIT 1',
    [rawEmail],
    (regErr, regProfile) => {
      if (regErr) {
        return res.status(500).json({ success: false, message: 'Failed to load student profile.' });
      }

      db.all(
        `
        SELECT qs.session_id, qs.registration_id, qs.student_name, qs.student_email, qs.field, qs.skill_level,
               qs.career_goal, qs.score, qs.total_questions, qs.percentage, qs.topic_breakdown,
               qs.time_taken_seconds, qs.created_at,
               r.name AS reg_name, r.email AS reg_email
        FROM quiz_sessions qs
        LEFT JOIN registrations r ON qs.registration_id = r.id
        WHERE qs.submitted = 1
          AND (LOWER(qs.student_email) = ? OR LOWER(r.email) = ?)
        ORDER BY qs.created_at DESC
        `,
        [rawEmail, rawEmail],
        (sessErr, rows) => {
          if (sessErr) {
            return res.status(500).json({ success: false, message: 'Failed to load stored test history.' });
          }

          const attempts = (rows || []).map((row) => {
            const topicBreakdown = JSON.parse(row.topic_breakdown || '[]').map((t) => ({
              ...t,
              recommendation: t.recommendation || getMistakeRecommendation(t.topic, ''),
            }));
            const totalQ = row.total_questions || 30;
            const score = Number(row.score || 0);
            const pct = Number(row.percentage || 0);
            return {
              sessionId: row.session_id,
              field: row.field || row.career_goal || 'Core CS & DSA',
              level: row.skill_level,
              careerGoal: row.career_goal,
              score,
              totalQuestions: totalQ,
              mistakeCount: Math.max(0, totalQ - score),
              percentage: pct,
              timeTakenSeconds: row.time_taken_seconds || 0,
              evaluation: getReadinessEvaluation(pct, row.skill_level),
              topicBreakdown,
              createdAt: row.created_at,
            };
          });

          const totalAttempts = attempts.length;
          const bestPercentage = totalAttempts ? Math.max(...attempts.map((a) => a.percentage)) : 0;
          const averagePercentage = totalAttempts
            ? Number((attempts.reduce((s, a) => s + a.percentage, 0) / totalAttempts).toFixed(1))
            : 0;
          const totalCorrect = attempts.reduce((s, a) => s + a.score, 0);
          const totalQuestionsAnswered = attempts.reduce((s, a) => s + a.totalQuestions, 0);

          const profile = regProfile
            ? {
                name: regProfile.name,
                email: regProfile.email,
                field: regProfile.field || 'Core CS & DSA',
                skillLevel: regProfile.skill_level,
                careerGoal: regProfile.career_goal,
                preparation: regProfile.preparation,
                memberSince: regProfile.created_at,
              }
            : attempts.length
              ? {
                  name: rows[0].student_name || rows[0].reg_name || rawEmail.split('@')[0],
                  email: rawEmail,
                  field: attempts[0].field,
                  skillLevel: attempts[0].level,
                  careerGoal: attempts[0].careerGoal,
                  preparation: '',
                  memberSince: attempts[attempts.length - 1].createdAt,
                }
              : null;

          res.json({
            success: true,
            profile,
            stats: {
              totalAttempts,
              bestPercentage,
              averagePercentage,
              totalCorrect,
              totalQuestionsAnswered,
            },
            attempts,
          });
        }
      );
    }
  );
});

// Backward-compatible score save endpoint (no longer hardcoded to /10)
app.post('/api/save-score', (req, res) => {
  const { email, registrationId, score, totalQuestions } = req.body || {};
  const total = Number(totalQuestions) || 30;
  const numScore = Number(score);

  if ((!email && !registrationId) || Number.isNaN(numScore)) {
    return res.status(400).json({ success: false, message: 'Candidate identifier and score are required.' });
  }

  const percentage = Number(((numScore / total) * 100).toFixed(1));
  const query = registrationId
    ? 'UPDATE registrations SET score = ?, total_questions = ?, percentage = ? WHERE id = ?'
    : `UPDATE registrations SET score = ?, total_questions = ?, percentage = ?
       WHERE id = (SELECT id FROM registrations WHERE email = ? ORDER BY id DESC LIMIT 1)`;
  const params = registrationId
    ? [numScore, total, percentage, Number(registrationId)]
    : [numScore, total, percentage, email.trim()];

  db.run(query, params, (err) => {
    if (err) {
      console.error('❌ Error updating score:', err.message);
      return res.status(500).json({ success: false, message: 'Failed to update score.' });
    }
    console.log(`✅ Score updated: ${numScore} / ${total} (${percentage}%)`);
    res.json({ success: true, message: 'Score saved successfully.' });
  });
});

// Contact form endpoint (replaces broken thankyou.html POST)
app.post('/api/contact', (req, res) => {
  const { name, email, subject, message } = req.body || {};

  if (!name || !email || !message) {
    return res.status(400).json({ success: false, message: 'Name, email, and message are required.' });
  }

  const cleanName = String(name).trim();
  const cleanEmail = String(email).trim();
  const cleanSubject = String(subject || 'General Inquiry').trim();
  const cleanMessage = String(message).trim();

  db.run(
    'INSERT INTO contact_messages (name, email, subject, message) VALUES (?, ?, ?, ?)',
    [cleanName, cleanEmail, cleanSubject, cleanMessage],
    function (err) {
      if (err) {
        console.error('❌ Error saving contact message:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to save contact message.' });
      }

      const logFilePath = path.join(__dirname, 'notifications.log');
      const timestamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
      fs.appendFileSync(
        logFilePath,
        `[${timestamp}] Contact Message from ${cleanName} (${cleanEmail}) - ${cleanSubject}:\n${cleanMessage}\n--------------------------------------------------\n`
      );

      console.log(`📩 Contact message saved [ID: ${this.lastID}] from ${cleanName} (${cleanEmail})`);
      sendContactNotificationEmail({
        name: cleanName,
        email: cleanEmail,
        subject: cleanSubject,
        message: cleanMessage,
      }).catch((e) => console.error('Contact email error:', e));

      res.status(201).json({
        success: true,
        id: this.lastID,
        message: 'Thank you for reaching out! Your message has been received.',
      });
    }
  );
});

// Admin Authentication Endpoints
app.post('/api/admin/login', (req, res) => {
  const { email, password } = req.body || {};
  const cfg = getAdminConfig();

  if (!cfg.password) {
    return res.status(503).json({
      success: false,
      message: 'Admin password is not configured in server .env.',
    });
  }

  const inputEmail = String(email || '').trim().toLowerCase();
  const inputPass = String(password || '');

  if (!safeEqualStrings(inputEmail, cfg.email) || !safeEqualStrings(inputPass, cfg.password)) {
    return res.status(401).json({ success: false, message: 'Invalid admin email or password.' });
  }

  const token = signAdminToken(cfg.email);
  res.setHeader(
    'Set-Cookie',
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(ADMIN_SESSION_TTL_MS / 1000)}`
  );

  res.json({
    success: true,
    admin: { email: cfg.email, role: 'Admin' },
  });
});

app.post('/api/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
  res.json({ success: true });
});

app.get('/api/admin/session', (req, res) => {
  const admin = getAuthenticatedAdmin(req);
  if (!admin) {
    return res.status(401).json({ success: false, authenticated: false });
  }
  res.json({
    success: true,
    authenticated: true,
    admin: { email: admin.email, role: 'Admin' },
  });
});

// Get complete candidate roster with test status, scores, and mistakes summary (Protected: Admin Only)
app.get('/api/registrations', requireAdmin, (req, res) => {
  db.all('SELECT * FROM registrations ORDER BY id DESC', [], (err, regs) => {
    if (err) {
      console.error('❌ Error fetching registrations:', err.message);
      return res.status(500).json({ success: false, message: 'Failed to fetch registrations.' });
    }

    db.all(
      'SELECT session_id, registration_id, student_email, field, skill_level, score, total_questions, percentage, topic_breakdown, time_taken_seconds, submitted, created_at FROM quiz_sessions ORDER BY created_at DESC',
      [],
      (sessErr, sessions) => {
        if (sessErr) {
          return res.json({ success: true, count: regs.length, data: regs });
        }

        const enriched = regs.map((r) => {
          const emailLower = String(r.email || '').trim().toLowerCase();
          const matching = (sessions || []).filter(
            (s) => s.registration_id === r.id || (emailLower && String(s.student_email || '').trim().toLowerCase() === emailLower)
          );
          const submittedSessions = matching.filter((s) => s.submitted === 1);
          const latestSubmitted = submittedSessions[0] || null;
          const hasStartedOnly = !latestSubmitted && matching.length > 0;

          const totalQ = (latestSubmitted && latestSubmitted.total_questions) || r.total_questions || 30;
          const score = latestSubmitted ? latestSubmitted.score : r.score;
          const hasScore = score !== null && score !== undefined;
          const percentage = latestSubmitted ? latestSubmitted.percentage : r.percentage;
          const rawTopics = (latestSubmitted && latestSubmitted.topic_breakdown) || r.topic_breakdown || '[]';
          let weakTopics = [];
          try {
            weakTopics = JSON.parse(rawTopics)
              .filter((t) => t.accuracy < 75)
              .map((t) => `${t.topic} (${t.accuracy}%)`);
          } catch {
            weakTopics = [];
          }

          let testStatus = 'Not Attempted';
          if (latestSubmitted || hasScore) testStatus = 'Completed';
          else if (hasStartedOnly) testStatus = 'In Progress';

          return {
            ...r,
            score: hasScore ? score : null,
            total_questions: totalQ,
            percentage: percentage !== null && percentage !== undefined ? percentage : null,
            time_taken_seconds: (latestSubmitted && latestSubmitted.time_taken_seconds) || r.time_taken_seconds || null,
            test_status: testStatus,
            attempt_count: submittedSessions.length,
            latest_session_id: latestSubmitted ? latestSubmitted.session_id : null,
            mistake_count: hasScore ? Math.max(0, totalQ - Number(score)) : null,
            weak_topics: weakTopics,
          };
        });

        res.json({ success: true, count: enriched.length, data: enriched });
      }
    );
  });
});

// Full Candidate Report & Mistakes Inspector (Protected: Admin Only)
app.get('/api/admin/candidate/:id/report', requireAdmin, (req, res) => {
  const regId = Number(req.params.id);
  if (!regId) return res.status(400).json({ success: false, message: 'Invalid candidate ID.' });

  db.get('SELECT * FROM registrations WHERE id = ?', [regId], (err, reg) => {
    if (err) return res.status(500).json({ success: false, message: 'Failed to load candidate.' });
    if (!reg) return res.status(404).json({ success: false, message: 'Candidate not found.' });

    const emailLower = String(reg.email || '').trim().toLowerCase();
    db.all(
      `
      SELECT * FROM quiz_sessions
      WHERE submitted = 1 AND (registration_id = ? OR LOWER(student_email) = ?)
      ORDER BY created_at DESC
      `,
      [regId, emailLower],
      (sessErr, sessions) => {
        if (sessErr) return res.status(500).json({ success: false, message: 'Failed to load candidate attempts.' });

        const attempts = (sessions || []).map((s) => {
          const questions = JSON.parse(s.questions_json || '[]');
          const answers = JSON.parse(s.answers_json || '{}');
          const topicBreakdown = JSON.parse(s.topic_breakdown || '[]');
          const review = questions.map((q) => {
            const userAnswer = answers[`q${q.number}`] || answers[q.id] || null;
            const isCorrect = userAnswer === q.ans;
            return {
              number: q.number,
              topic: q.topic,
              q: q.q,
              options: q.options,
              userAnswer,
              correctAnswer: q.ans,
              isCorrect,
              explanation: q.explanation || '',
            };
          });
          return {
            sessionId: s.session_id,
            field: s.field || reg.field || 'Core CS & DSA',
            level: s.skill_level,
            score: s.score,
            totalQuestions: s.total_questions,
            percentage: s.percentage,
            timeTakenSeconds: s.time_taken_seconds || 0,
            createdAt: s.created_at,
            topicBreakdown,
            mistakes: review.filter((r) => !r.isCorrect),
            review,
          };
        });

        res.json({
          success: true,
          candidate: reg,
          attempts,
        });
      }
    );
  });
});

// Delete a registration record (Protected: Admin Only)
app.delete('/api/registrations/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ success: false, message: 'Invalid ID.' });

  db.run('DELETE FROM registrations WHERE id = ?', [id], function (err) {
    if (err) return res.status(500).json({ success: false, message: 'Failed to delete record.' });
    res.json({ success: true, deleted: this.changes });
  });
});

// Get all contact messages (Protected: Admin Only)
app.get('/api/contacts', requireAdmin, (req, res) => {
  db.all('SELECT * FROM contact_messages ORDER BY id DESC', [], (err, rows) => {
    if (err) {
      console.error('❌ Error fetching contact messages:', err.message);
      return res.status(500).json({ success: false, message: 'Failed to fetch contact messages.' });
    }
    res.json({ success: true, count: rows.length, data: rows });
  });
});

// Private Admin Dashboard Route (Login-gated inside admin.html; APIs require Admin cookie)
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});

// Start Server
app.listen(PORT, () => {
  console.log('====================================================');
  console.log(`🚀 Intern Ignite Server is running on port ${PORT}`);
  console.log(`🌐 Website URL: http://localhost:${PORT}`);
  console.log(`📊 Admin Panel: http://localhost:${PORT}/admin`);
  console.log(`💾 SQLite Database: ${dbPath}`);
  console.log('====================================================');
});
