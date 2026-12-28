import { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import nodemailer from "nodemailer";
import { pool } from "../db/pool.js";

interface RegisterBody {
  email: string;
  username: string;
  displayName: string;
  password: string;
}

interface LoginBody {
  email: string;
  password: string;
}

export async function authRoutes(app: FastifyInstance) {
  app.post<{ Body: RegisterBody }>("/auth/register", async (request, reply) => {
    const email = request.body.email?.trim().toLowerCase();
    const username = request.body.username?.trim().toLowerCase();
    const displayName = request.body.displayName?.trim();
    const password = request.body.password;

    if (!email || !username || !displayName || !password || password.length < 6) {
      return reply.status(400).send({
        error: "Preencha email, username, displayName e senha (mínimo 6 caracteres).",
      });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    try {
      const result = await pool.query(
        `INSERT INTO users (email, username, display_name, password_hash)
         VALUES ($1, $2, $3, $4)
         RETURNING id, email, username, display_name, avatar_url, status, created_at`,
        [email, username, displayName, passwordHash]
      );

      const user = result.rows[0];
      const token = app.jwt.sign({ sub: user.id, username: user.username });

      return reply.status(201).send({ user, token });
    } catch (err: any) {
      if (err.code === "23505") {
        return reply.status(409).send({ error: "E-mail ou username já está em uso." });
      }
      throw err;
    }
  });

  app.post<{ Body: LoginBody }>("/auth/login", async (request, reply) => {
    const email = request.body.email?.trim().toLowerCase();
    const password = request.body.password;

    if (!email || !password) {
      return reply.status(400).send({ error: "E-mail e senha são obrigatórios." });
    }

    const result = await pool.query(
      `SELECT id, email, username, display_name, avatar_url, status, password_hash
       FROM users
       WHERE email = $1`,
      [email]
    );

    const user = result.rows[0];
    if (!user) {
      return reply.status(401).send({ error: "Credenciais inválidas." });
    }

    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      return reply.status(401).send({ error: "Credenciais inválidas." });
    }

    await pool.query(`UPDATE users SET status = 'online', updated_at = NOW() WHERE id = $1`, [
      user.id,
    ]);

    const token = app.jwt.sign({ sub: user.id, username: user.username });
    const { password_hash: _, ...safeUser } = user;
    return reply.send({ user: { ...safeUser, status: "online" }, token });
  });

  // ---- Redefinição de senha por e-mail ----
  // Tabela criada sob demanda (o projeto não tem migrations). O token vai
  // hasheado (SHA-256) pro banco; o valor puro só existe no link do e-mail.
  async function ensureResetTable() {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS password_reset_tokens (
         id SERIAL PRIMARY KEY,
         user_id TEXT NOT NULL,
         token_hash TEXT NOT NULL UNIQUE,
         expires_at TIMESTAMPTZ NOT NULL,
         used_at TIMESTAMPTZ,
         created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
       )`
    );
  }

  function hashResetToken(token: string) {
    return createHash("sha256").update(token).digest("hex");
  }

  async function sendResetEmail(to: string, resetUrl: string) {
    const host = process.env.SMTP_HOST;
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    if (!host || !user || !pass) {
      console.warn(`[auth] SMTP não configurado. Link de redefinição para ${to}: ${resetUrl}`);
      return;
    }
    const port = Number(process.env.SMTP_PORT) || 587;
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    });
    await transporter.sendMail({
      from: process.env.SMTP_FROM || user,
      to,
      subject: "Redefinição de senha - Calvo's Chat",
      text: `Você pediu para redefinir sua senha no Calvo's Chat.\n\nAcesse o link abaixo (válido por 1 hora):\n${resetUrl}\n\nSe não foi você, ignore este e-mail.`,
      html: `<p>Você pediu para redefinir sua senha no Calvo's Chat.</p><p><a href="${resetUrl}">Clique aqui para criar uma nova senha</a> (válido por 1 hora).</p><p>Se não foi você, ignore este e-mail.</p>`,
    });
  }

  app.post<{ Body: { email: string } }>("/auth/forgot-password", async (request, reply) => {
    const email = request.body.email?.trim().toLowerCase();
    const generic = {
      ok: true,
      message: "Se o e-mail estiver cadastrado, você receberá um link para redefinir a senha.",
    };
    if (!email) return reply.send(generic);
    const result = await pool.query(`SELECT id, email FROM users WHERE email = $1`, [email]);
    const user = result.rows[0];
    if (!user) return reply.send(generic);
    await ensureResetTable();
    await pool.query(
      `UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`,
      [String(user.id)]
    );
    const token = randomBytes(32).toString("hex");
    await pool.query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 hour')`,
      [String(user.id), hashResetToken(token)]
    );
    const webUrl = (process.env.APP_WEB_URL || "http://localhost:5173").replace(/\/$/, "");
    try {
      await sendResetEmail(user.email, `${webUrl}/?resetToken=${token}`);
    } catch (err) {
      console.error("[auth] Falha ao enviar e-mail de redefinição:", err);
    }
    return reply.send(generic);
  });

  app.post<{ Body: { token: string; password: string } }>("/auth/reset-password", async (request, reply) => {
    const token = request.body.token?.trim();
    const password = request.body.password;
    if (!token || !password || password.length < 6) {
      return reply.status(400).send({ error: "Token e nova senha (mínimo 6 caracteres) são obrigatórios." });
    }
    await ensureResetTable();
    const result = await pool.query(
      `SELECT id, user_id FROM password_reset_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()`,
      [hashResetToken(token)]
    );
    const row = result.rows[0];
    if (!row) {
      return reply.status(400).send({ error: "Link inválido ou expirado. Peça um novo link de redefinição." });
    }
    const passwordHash = await bcrypt.hash(password, 10);
    await pool.query(`UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`, [passwordHash, row.user_id]);
    await pool.query(`UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`, [row.user_id]);
    return reply.send({ ok: true, message: "Senha redefinida. Entre com a nova senha." });
  });

  app.get(
    "/auth/me",
    {
      preHandler: [
        async (req, reply) => {
          try {
            await req.jwtVerify();
          } catch {
            return reply.status(401).send({ error: "Não autorizado." });
          }
        },
      ],
    },
    async (request, reply) => {
      const payload = request.user as { sub: string };
      const result = await pool.query(
        `SELECT id, email, username, display_name, avatar_url, status, created_at
         FROM users WHERE id = $1`,
        [payload.sub]
      );

      if (!result.rows[0]) {
        return reply.status(404).send({ error: "Usuário não encontrado." });
      }

      return reply.send({ user: result.rows[0] });
    }
  );
}
