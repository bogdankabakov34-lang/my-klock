const express = require('express');
const session = require('express-session');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcrypt');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static('public'));
app.use(session({
    secret: 'sperma_glod228',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 1000 * 60 * 60 * 24 } // 1 день
}));

// База данных SQLite
const db = new sqlite3.Database('./database.sqlite');

// Инициализация таблиц
db.serialize(() => {
    db.run(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            fullname TEXT NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password TEXT NOT NULL,
            avatar TEXT DEFAULT '/default-avatar.png',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS posts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            content TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS likes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            post_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(user_id, post_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS comments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            post_id INTEGER NOT NULL,
            content TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS follows (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            follower_id INTEGER NOT NULL,
            followee_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(follower_id, followee_id),
            FOREIGN KEY (follower_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (followee_id) REFERENCES users(id) ON DELETE CASCADE
        )
    `);
});

// ========== API РОУТЫ ==========

// Регистрация
app.post('/api/register', async (req, res) => {
    const { username, fullname, email, password } = req.body;
    if (!username || !fullname || !email || !password) {
        return res.status(400).json({ error: 'Все поля обязательны' });
    }
    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        db.run(
            'INSERT INTO users (username, fullname, email, password) VALUES (?, ?, ?, ?)',
            [username, fullname, email, hashedPassword],
            function(err) {
                if (err) {
                    if (err.message.includes('UNIQUE')) {
                        return res.status(400).json({ error: 'Пользователь или email уже существует' });
                    }
                    return res.status(500).json({ error: 'Ошибка сервера' });
                }
                res.json({ id: this.lastID, message: 'Регистрация успешна' });
            }
        );
    } catch (err) {
        res.status(500).json({ error: 'Ошибка сервера' });
    }
});

// Вход
app.post('/api/login', (req, res) => {
    const { login, password } = req.body;
    if (!login || !password) {
        return res.status(400).json({ error: 'Введите логин/email и пароль' });
    }
    db.get(
        'SELECT * FROM users WHERE username = ? OR email = ?',
        [login, login],
        async (err, user) => {
            if (err || !user) {
                return res.status(401).json({ error: 'Неверные учётные данные' });
            }
            const valid = await bcrypt.compare(password, user.password);
            if (!valid) {
                return res.status(401).json({ error: 'Неверные учётные данные' });
            }
            req.session.userId = user.id;
            req.session.username = user.username;
            res.json({ id: user.id, username: user.username, fullname: user.fullname, avatar: user.avatar });
        }
    );
});

// Выход
app.post('/api/logout', (req, res) => {
    req.session.destroy();
    res.json({ message: 'Выход выполнен' });
});

// Проверка авторизации (кто я)
app.get('/api/me', (req, res) => {
    if (!req.session.userId) {
        return res.status(401).json({ error: 'Не авторизован' });
    }
    db.get('SELECT id, username, fullname, email, avatar FROM users WHERE id = ?', [req.session.userId], (err, user) => {
        if (err || !user) return res.status(401).json({ error: 'Пользователь не найден' });
        res.json(user);
    });
});

// Получить ленту (посты + информация о лайках/комментариях/авторах)
app.get('/api/posts', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Не авторизован' });
    const userId = req.session.userId;
    // Получаем посты друзей и свои (если нет друзей – всё равно свои)
    // Можно выбрать посты всех пользователей, но для простоты показаны все, отсортированные по дате
    const query = `
        SELECT 
            p.id, p.content, p.created_at,
            u.id as user_id, u.username, u.fullname, u.avatar,
            (SELECT COUNT(*) FROM likes WHERE post_id = p.id) as likes_count,
            (SELECT COUNT(*) FROM comments WHERE post_id = p.id) as comments_count,
            EXISTS(SELECT 1 FROM likes WHERE post_id = p.id AND user_id = ?) as liked_by_me
        FROM posts p
        JOIN users u ON p.user_id = u.id
        ORDER BY p.created_at DESC
    `;
    db.all(query, [userId], (err, posts) => {
        if (err) return res.status(500).json({ error: err.message });
        // Для каждого поста получим последние комментарии (например, 3)
        const promises = posts.map(post => {
            return new Promise((resolve) => {
                db.all(
                    `SELECT c.id, c.content, c.created_at, u.username, u.avatar, u.fullname
                     FROM comments c
                     JOIN users u ON c.user_id = u.id
                     WHERE c.post_id = ?
                     ORDER BY c.created_at DESC LIMIT 5`,
                    [post.id],
                    (err, comments) => {
                        post.comments = comments || [];
                        resolve();
                    }
                );
            });
        });
        Promise.all(promises).then(() => res.json(posts));
    });
});

// Создать пост
app.post('/api/posts', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Не авторизован' });
    const { content } = req.body;
    if (!content || content.trim() === '') {
        return res.status(400).json({ error: 'Текст поста не может быть пустым' });
    }
    db.run(
        'INSERT INTO posts (user_id, content) VALUES (?, ?)',
        [req.session.userId, content.trim()],
        function(err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ id: this.lastID, message: 'Пост опубликован' });
        }
    );
});

// Лайк / убрать лайк
app.post('/api/posts/:id/like', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Не авторизован' });
    const postId = req.params.id;
    const userId = req.session.userId;
    db.get('SELECT id FROM likes WHERE user_id = ? AND post_id = ?', [userId, postId], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (row) {
            // Удалить лайк
            db.run('DELETE FROM likes WHERE user_id = ? AND post_id = ?', [userId, postId], (err) => {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ liked: false });
            });
        } else {
            // Добавить лайк
            db.run('INSERT INTO likes (user_id, post_id) VALUES (?, ?)', [userId, postId], (err) => {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ liked: true });
            });
        }
    });
});

// Добавить комментарий
app.post('/api/posts/:id/comment', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Не авторизован' });
    const postId = req.params.id;
    const userId = req.session.userId;
    const { content } = req.body;
    if (!content || content.trim() === '') {
        return res.status(400).json({ error: 'Комментарий не может быть пустым' });
    }
    db.run(
        'INSERT INTO comments (user_id, post_id, content) VALUES (?, ?, ?)',
        [userId, postId, content.trim()],
        function(err) {
            if (err) return res.status(500).json({ error: err.message });
            // Вернём новый комментарий с данными пользователя
            db.get(
                `SELECT c.id, c.content, c.created_at, u.username, u.avatar, u.fullname
                 FROM comments c JOIN users u ON c.user_id = u.id
                 WHERE c.id = ?`,
                [this.lastID],
                (err, comment) => {
                    if (err) return res.json({ id: this.lastID, message: 'Комментарий добавлен' });
                    res.json(comment);
                }
            );
        }
    );
});

// Получить пользователей для поиска/подписки
app.get('/api/users/search', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Не авторизован' });
    const q = req.query.q || '';
    db.all(
        `SELECT id, username, fullname, avatar 
         FROM users 
         WHERE id != ? AND (username LIKE ? OR fullname LIKE ?) 
         LIMIT 20`,
        [req.session.userId, `%${q}%`, `%${q}%`],
        (err, users) => {
            if (err) return res.status(500).json({ error: err.message });
            // Проверим, подписан ли уже текущий пользователь на каждого из них
            const followerId = req.session.userId;
            const promises = users.map(user => {
                return new Promise((resolve) => {
                    db.get('SELECT id FROM follows WHERE follower_id = ? AND followee_id = ?', [followerId, user.id], (err, row) => {
                        user.is_following = !!row;
                        resolve();
                    });
                });
            });
            Promise.all(promises).then(() => res.json(users));
        }
    );
});

// Подписаться / отписаться
app.post('/api/users/:id/follow', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Не авторизован' });
    const followeeId = req.params.id;
    const followerId = req.session.userId;
    if (followerId == followeeId) {
        return res.status(400).json({ error: 'Нельзя подписаться на себя' });
    }
    db.get('SELECT id FROM follows WHERE follower_id = ? AND followee_id = ?', [followerId, followeeId], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (row) {
            // отписаться
            db.run('DELETE FROM follows WHERE follower_id = ? AND followee_id = ?', [followerId, followeeId], (err) => {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ following: false });
            });
        } else {
            // подписаться
            db.run('INSERT INTO follows (follower_id, followee_id) VALUES (?, ?)', [followerId, followeeId], (err) => {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ following: true });
            });
        }
    });
});

// Получить профиль пользователя и количество подписчиков/друзей
app.get('/api/profile/:id', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Не авторизован' });
    const userId = req.params.id;
    db.get('SELECT id, username, fullname, avatar, created_at FROM users WHERE id = ?', [userId], (err, user) => {
        if (err || !user) return res.status(404).json({ error: 'Пользователь не найден' });
        db.get('SELECT COUNT(*) as followers FROM follows WHERE followee_id = ?', [userId], (err, followers) => {
            db.get('SELECT COUNT(*) as following FROM follows WHERE follower_id = ?', [userId], (err, following) => {
                db.get('SELECT COUNT(*) as posts_count FROM posts WHERE user_id = ?', [userId], (err, postsCount) => {
                    res.json({
                        ...user,
                        followers: followers.followers,
                        following: following.following,
                        posts_count: postsCount.posts_count
                    });
                });
            });
        });
    });
});

// Слушаем порт
app.listen(PORT, () => {
    console.log(`Сервер запущен на http://localhost:${PORT}`);
});