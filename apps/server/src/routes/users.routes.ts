import { FastifyInstance } from "fastify";
import { pool } from "../db/pool.js";

async function requireAuth(request: any, reply: any) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.status(401).send({ error: "Token inválido ou ausente." });
  }
}

export async function usersRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  // Busca usuários por username ou display_name (exclui o próprio usuário)
  app.get<{ Querystring: { q?: string } }>("/users/search", async (request, reply) => {
    const currentUserId = (request.user as { sub: string }).sub;
    const q = (request.query.q || "").trim().toLowerCase();

    if (q.length < 2) {
      return reply.status(400).send({ error: "Informe ao menos 2 caracteres em ?q=" });
    }

    const pattern = `%${q}%`;
    const result = await pool.query(
      `SELECT id, username, display_name, avatar_url, status
       FROM users
       WHERE id <> $1
         AND (LOWER(username) LIKE $2 OR LOWER(display_name) LIKE $2)
       ORDER BY username ASC
       LIMIT 20`,
      [currentUserId, pattern]
    );

    return { users: result.rows };
  });
}
