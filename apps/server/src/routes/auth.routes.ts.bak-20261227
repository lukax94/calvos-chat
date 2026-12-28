import { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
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
