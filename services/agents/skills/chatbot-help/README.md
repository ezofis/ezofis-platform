# Chatbot help articles

The EZOFIS AI Assistant answers "how do I… / what does … do" questions only from
the articles in this folder (`app/chatbot/help_articles.py`). When no article
covers a question, it tells the user to contact support.

- One file per topic, `*.md`, with a `title` and `keywords` front matter.
- Write for business users: what the agent does, what it needs, what you get back.
- Only state what the product really does. Do not add menu paths you have not checked.
- Files are read when the agents service starts and again when a file changes.

This README is not an article and is never shown to users.
