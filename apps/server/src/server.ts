import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";
import websocket from "@fastify/websocket";
import { pool } from "./db/pool.js";
import { authRoutes } from "./routes/auth.routes.js";
import { usersRoutes } from "./routes/users.routes.js";
import { friendsRoutes } from "./routes/friends.routes.js";
import { dmRoutes } from "./routes/dm.routes.js";
import { serversRoutes } from "./routes/servers.routes.js";
import { registerWsGateway } from "./ws/gateway.js";

const app = Fastify({ logger: true });

async function start() {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error("JWT_SECRET não definido no .env");
  }

  await app.register(cors, { origin: true });
  await app.register(jwt, { secret: jwtSecret });
  await app.register(websocket);

  app.get("/health", async () => {
    await pool.query("SELECT 1");
    return { status: "ok", app: "Calvo's Chat" };
  });

  await app.register(authRoutes);
  await app.register(usersRoutes);
  await app.register(friendsRoutes);
  await app.register(dmRoutes);
  await app.register(serversRoutes);
  await registerWsGateway(app);

  const port = Number(process.env.PORT) || 4000;
  const host = process.env.HOST || "0.0.0.0";

  await app.listen({ port, host });
  console.log(`Calvo's Chat API rodando em http://localhost:${port}`);
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
