# Intern Ignite - Internship Readiness Platform 🔥

A full-stack internship readiness assessment platform with **automatic 30-question level-based quiz generation**, SQLite persistence, topic-wise performance analytics, personalized recommendations, contact management, and an Admin Dashboard.

---

## ✨ Key Features

1. **Consistent Theme & Identity**:
   - Preserves the **Intern Ignite** brand, Flame SVG logo, dark indigo gradient (`linear-gradient(135deg, #1e1b4b, #312e81, #4338ca)`), and orange-amber accents (`#ff6b00`, `#ffb347`) uniformly across every page (`index.html`, `registration.html`, `quiz.html`, `result.html`, `recommendation.html`, `contact.html`, `admin.html`).

2. **Automatic Dynamic 30-Question Generator (`questionEngine.js`)**:
   - Generates **30 unique, numbered questions (1–30)** per attempt for **Beginner**, **Intermediate**, and **Advanced** tracks.
   - Combines **procedural / algorithmic generators** (randomized code outputs, CSS specificity, SQL traces, Big-O complexity, Event Loop ordering, Closure traces, Rate Limiter & Cache Latency math, LRU eviction) with a **multi-topic curated conceptual bank**.
   - Avoids repeating recently seen question IDs and shuffles options `A–D` on every session.

3. **Full Assessment Flow & Analytics**:
   - **Registration (`registration.html`)**: Inline validation, quick career goal chips, SQLite storage, and optional admin email notifications.
   - **Live Exam Interface (`quiz.html`)**: 30-minute timer, progress bar, 1–30 question navigator palette, Mark for Review, Focus Mode (1-by-1) or All-30 View, and server-side grading.
   - **Result & Review (`result.html`)**: Dynamic `Score / 30`, accuracy %, topic-wise progress bars, and question-by-question answer review with explanations.
   - **Recommendations (`recommendation.html`)**: Personalized roadmap tailored to weak topics and readiness tier.
   - **Contact (`contact.html`)**: Saves inquiries to SQLite (`contact_messages`) and `notifications.log`.
   - **Admin Dashboard (`admin.html` / `/admin`)**: Search/filter candidates, view `/ 30` scores, delete records, export CSV, and inspect contact messages.

---

## 🚀 How to Run

```powershell
cd "C:\Users\user\OneDrive\Documents\Desktop\our  Website"
npm start
```

Open in your browser:
- **Website**: http://localhost:5000
- **Admin Dashboard**: http://localhost:5000/admin
