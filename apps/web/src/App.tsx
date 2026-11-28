import { useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type ChannelMessage,
  type ChatMessage,
  type DiscoverServerItem,
  type DmChannelSummary,
  type FriendItem,
  type ServerItem,
  type ServerMemberItem,
  type UserProfile,
} from "./services/api";
import { chatSocket } from "./services/ws";

const TOKEN_STORAGE_KEY = "calvos_chat_token";

export function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(TOKEN_STORAGE_KEY));
  const [me, setMe] = useState<UserProfile | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authLoading, setAuthLoading] = useState(false);

  // Modo de visualização: "dm" ou "server"
  const [viewMode, setViewMode] = useState<"dm" | "server">("dm");

  // Amigos e busca
  const [friends, setFriends] = useState<FriendItem[]>([]);
  const [incoming, setIncoming] = useState<FriendItem[]>([]);
  const [friendUsernameInput, setFriendUsernameInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<UserProfile[]>([]);
  const [socialFeedback, setSocialFeedback] = useState("");

  // DMs e mensagens de DM
  const [dms, setDms] = useState<DmChannelSummary[]>([]);
  const [activeDmId, setActiveDmId] = useState<string | null>(null);
  const activeDmIdRef = useRef<string | null>(null);
  activeDmIdRef.current = activeDmId;
  const [dmMessages, setDmMessages] = useState<ChatMessage[]>([]);

  // Servidores, membros, canais e mensagens de canal
  const [servers, setServers] = useState<ServerItem[]>([]);
  const [discoverList, setDiscoverList] = useState<DiscoverServerItem[]>([]);
  const [serverMembers, setServerMembers] = useState<ServerMemberItem[]>([]);
  const [activeServerId, setActiveServerId] = useState<string | null>(null);
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null);
  const activeChannelIdRef = useRef<string | null>(null);
  activeChannelIdRef.current = activeChannelId;

  const [channelMessages, setChannelMessages] = useState<ChannelMessage[]>([]);
  const [newServerName, setNewServerName] = useState("");
  const [newChannelName, setNewChannelName] = useState("");
  const [addMemberUsername, setAddMemberUsername] = useState("");
  const [serverFeedback, setServerFeedback] = useState("");

  const [draft, setDraft] = useState("");
  const [wsConnected, setWsConnected] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const activeDm = useMemo(
    () => dms.find((d) => d.dm_channel_id === activeDmId) || null,
    [dms, activeDmId]
  );

  const activeServer = useMemo(
    () => servers.find((s) => s.id === activeServerId) || null,
    [servers, activeServerId]
  );

  const activeChannel = useMemo(
    () => activeServer?.channels.find((c) => c.id === activeChannelId) || null,
    [activeServer, activeChannelId]
  );

  const otherParticipants = useMemo(() => {
    if (!activeDm || !me) return [];
    return activeDm.participants.filter((p) => p.id !== me.id);
  }, [activeDm, me]);

  async function refreshAll(currentToken: string) {
    const [friendsData, dmsData, serversData, discoverData] = await Promise.all([
      api.getFriends(currentToken),
      api.listDms(currentToken),
      api.listServers(currentToken),
      api.discoverServers(currentToken),
    ]);
    setFriends(friendsData.friends);
    setIncoming(friendsData.incoming);
    setDms(dmsData.dms);
    setServers(serversData.servers);
    setDiscoverList(discoverData.servers);
  }

  async function refreshServerMembers(currentToken: string, serverId: string) {
    const res = await api.getServerMembers(serverId, currentToken);
    setServerMembers(res.members);
  }

  useEffect(() => {
    if (!token) {
      chatSocket.disconnect();
      setWsConnected(false);
      setMe(null);
      return;
    }

    let cancelled = false;

    api
      .me(token)
      .then(async (res) => {
        if (cancelled) return;
        setMe(res.user);
        await refreshAll(token);
        chatSocket.connect(token);
      })
      .catch((err: any) => {
        if (cancelled) return;
        setAuthError(err?.message || "Falha ao validar sessão em /auth/me.");
      });

    const unsubscribe = chatSocket.onEvent((ev) => {
      if (ev.type === "ready") {
        setWsConnected(true);
      } else if (ev.type === "dm:new") {
        if (ev.data.dm_channel_id === activeDmIdRef.current) {
          setDmMessages((prev) =>
            prev.some((m) => m.id === ev.data.id) ? prev : [...prev, ev.data]
          );
        }
        api.listDms(token).then((res) => setDms(res.dms)).catch(() => {});
      } else if (ev.type === "channel:new") {
        if (ev.data.message.channel_id === activeChannelIdRef.current) {
          setChannelMessages((prev) =>
            prev.some((m) => m.id === ev.data.message.id) ? prev : [...prev, ev.data.message]
          );
        }
      } else if (ev.type === "friend:request") {
        setIncoming((prev) =>
          prev.some((item) => item.friendship_id === ev.data.friendship_id)
            ? prev
            : [ev.data, ...prev]
        );
      } else if (ev.type === "friend:accepted") {
        setFriends((prev) =>
          prev.some((item) => item.friendship_id === ev.data.friendship_id)
            ? prev
            : [...prev, ev.data]
        );
      } else if (ev.type === "presence:update") {
        setFriends((prev) =>
          prev.map((f) => (f.id === ev.data.userId ? { ...f, status: ev.data.status } : f))
        );
        setServerMembers((prev) =>
          prev.map((m) => (m.id === ev.data.userId ? { ...m, status: ev.data.status } : m))
        );
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
      chatSocket.disconnect();
      setWsConnected(false);
    };
  }, [token]);

  useEffect(() => {
    if (!token || !activeDmId || viewMode !== "dm") {
      setDmMessages([]);
      return;
    }
    api
      .getDmMessages(activeDmId, token)
      .then((res) => setDmMessages(res.messages))
      .catch((err) => console.error(err));
  }, [token, activeDmId, viewMode]);

  useEffect(() => {
    if (!token || !activeServerId || viewMode !== "server") {
      setServerMembers([]);
      return;
    }
    refreshServerMembers(token, activeServerId).catch((err) => console.error(err));
  }, [token, activeServerId, viewMode]);

  useEffect(() => {
    if (!token || !activeChannelId || viewMode !== "server") {
      setChannelMessages([]);
      return;
    }
    api
      .getChannelMessages(activeChannelId, token)
      .then((res) => setChannelMessages(res.messages))
      .catch((err) => console.error(err));
  }, [token, activeChannelId, viewMode]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [dmMessages, channelMessages]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError("");
    setAuthLoading(true);
    try {
      const res =
        authMode === "login"
          ? await api.login({ email, password })
          : await api.register({ email, username, displayName, password });

      localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
      setToken(res.token);
      setMe(res.user);
      setPassword("");
    } catch (err: any) {
      setAuthError(err.message || "Falha na autenticação.");
    } finally {
      setAuthLoading(false);
    }
  }

  function handleLogout() {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);
    setActiveDmId(null);
    setActiveChannelId(null);
  }

  async function handleSendFriendRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !friendUsernameInput.trim()) return;
    setSocialFeedback("");
    try {
      await api.sendFriendRequest(friendUsernameInput.trim(), token);
      setFriendUsernameInput("");
      setSocialFeedback("Solicitação de amizade enviada!");
      await refreshAll(token);
    } catch (err: any) {
      setSocialFeedback(err.message);
    }
  }

  async function handleSearchUsers(e: React.FormEvent) {
    e.preventDefault();
    if (!token || searchQuery.trim().length < 2) return;
    setSocialFeedback("");
    try {
      const res = await api.searchUsers(searchQuery.trim(), token);
      setSearchResults(res.users);
    } catch (err: any) {
      setSocialFeedback(err.message);
    }
  }

  async function handleAccept(friendshipId: string) {
    if (!token) return;
    await api.acceptFriendRequest(friendshipId, token);
    await refreshAll(token);
  }

  async function handleDecline(friendshipId: string) {
    if (!token) return;
    await api.declineFriendRequest(friendshipId, token);
    await refreshAll(token);
  }

  async function handleOpenDmWithUser(targetUserId: string) {
    if (!token) return;
    const { dmChannelId } = await api.openOrCreateDm(targetUserId, token);
    await refreshAll(token);
    setViewMode("dm");
    setActiveDmId(dmChannelId);
  }

  async function handleCreateServer(e: React.FormEvent) {
    e.preventDefault();
    if (!token || newServerName.trim().length < 2) return;
    setServerFeedback("");
    try {
      const { server } = await api.createServer(newServerName.trim(), token);
      setNewServerName("");
      await refreshAll(token);
      setViewMode("server");
      setActiveServerId(server.id);
      setActiveChannelId(server.channels[0]?.id || null);
    } catch (err: any) {
      setServerFeedback(err.message);
    }
  }

  async function handleJoinServer(serverId: string) {
    if (!token) return;
    setServerFeedback("");
    try {
      await api.joinServer(serverId, token);
      const serversData = await api.listServers(token);
      const discoverData = await api.discoverServers(token);
      setServers(serversData.servers);
      setDiscoverList(discoverData.servers);
      const joined = serversData.servers.find((s) => s.id === serverId);
      setViewMode("server");
      setActiveServerId(serverId);
      setActiveChannelId(joined?.channels[0]?.id || null);
      await refreshServerMembers(token, serverId);
    } catch (err: any) {
      setServerFeedback(err.message);
    }
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !activeServerId || !addMemberUsername.trim()) return;
    setServerFeedback("");
    try {
      const { member } = await api.addServerMember(
        activeServerId,
        addMemberUsername.trim(),
        token
      );
      setAddMemberUsername("");
      setServerFeedback(`@${member.username} adicionado ao servidor!`);
      await Promise.all([
        refreshServerMembers(token, activeServerId),
        api.discoverServers(token).then((d) => setDiscoverList(d.servers)),
      ]);
    } catch (err: any) {
      setServerFeedback(err.message);
    }
  }

  async function handleCreateChannel(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !activeServerId || newChannelName.trim().length < 2) return;
    setServerFeedback("");
    try {
      const { channel } = await api.createChannel(activeServerId, newChannelName.trim(), token);
      setNewChannelName("");
      await refreshAll(token);
      setActiveChannelId(channel.id);
    } catch (err: any) {
      setServerFeedback(err.message);
    }
  }

  function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    try {
      if (viewMode === "dm" && activeDmId) {
        chatSocket.sendDmMessage(activeDmId, draft.trim());
        setDraft("");
      } else if (viewMode === "server" && activeChannelId) {
        chatSocket.sendChannelMessage(activeChannelId, draft.trim());
        setDraft("");
      }
    } catch (err: any) {
      alert(err.message || "Erro ao enviar mensagem.");
    }
  }

  function getDmTitle(dm: DmChannelSummary) {
    if (!me) return "DM";
    const others = dm.participants.filter((p) => p.id !== me.id);
    if (others.length === 0) return "Conversa";
    return others.map((p) => p.displayName || p.username).join(", ");
  }

  if (!token) {
    return (
      <div
        style={{
          minHeight: "100vh",
          background: "#1e1f22",
          color: "#f2f3f5",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "system-ui, sans-serif",
          padding: 16,
        }}
      >
        <form
          onSubmit={handleAuthSubmit}
          style={{
            width: "100%",
            maxWidth: 400,
            background: "#2b2d31",
            padding: 28,
            borderRadius: 10,
          }}
        >
          <h1 style={{ margin: "0 0 6px", fontSize: 24 }}>Calvo&apos;s Chat</h1>
          <p style={{ margin: "0 0 20px", color: "#b5bac1", fontSize: 14 }}>
            {authMode === "login"
              ? "Entre na sua conta para conversar em tempo real."
              : "Crie sua conta no Calvo's Chat."}
          </p>

          <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
            <button
              type="button"
              onClick={() => setAuthMode("login")}
              style={{
                flex: 1,
                padding: 8,
                borderRadius: 6,
                border: "none",
                cursor: "pointer",
                background: authMode === "login" ? "#5865f2" : "#1e1f22",
                color: "#fff",
              }}
            >
              Login
            </button>
            <button
              type="button"
              onClick={() => setAuthMode("register")}
              style={{
                flex: 1,
                padding: 8,
                borderRadius: 6,
                border: "none",
                cursor: "pointer",
                background: authMode === "register" ? "#5865f2" : "#1e1f22",
                color: "#fff",
              }}
            >
              Cadastrar
            </button>
          </div>

          <label style={{ display: "block", fontSize: 12, marginBottom: 4, color: "#b5bac1" }}>
            E-mail
          </label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{
              width: "100%",
              padding: 10,
              marginBottom: 12,
              borderRadius: 6,
              border: "1px solid #1e1f22",
              background: "#1e1f22",
              color: "#fff",
              boxSizing: "border-box",
            }}
          />

          {authMode === "register" && (
            <>
              <label style={{ display: "block", fontSize: 12, marginBottom: 4, color: "#b5bac1" }}>
                Username
              </label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                style={{
                  width: "100%",
                  padding: 10,
                  marginBottom: 12,
                  borderRadius: 6,
                  border: "1px solid #1e1f22",
                  background: "#1e1f22",
                  color: "#fff",
                  boxSizing: "border-box",
                }}
              />

              <label style={{ display: "block", fontSize: 12, marginBottom: 4, color: "#b5bac1" }}>
                Nome de exibição
              </label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                style={{
                  width: "100%",
                  padding: 10,
                  marginBottom: 12,
                  borderRadius: 6,
                  border: "1px solid #1e1f22",
                  background: "#1e1f22",
                  color: "#fff",
                  boxSizing: "border-box",
                }}
              />
            </>
          )}

          <label style={{ display: "block", fontSize: 12, marginBottom: 4, color: "#b5bac1" }}>
            Senha
          </label>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={{
              width: "100%",
              padding: 10,
              marginBottom: 16,
              borderRadius: 6,
              border: "1px solid #1e1f22",
              background: "#1e1f22",
              color: "#fff",
              boxSizing: "border-box",
            }}
          />

          {authError && (
            <div style={{ color: "#f87171", fontSize: 13, marginBottom: 12 }}>{authError}</div>
          )}

          <button
            type="submit"
            disabled={authLoading}
            style={{
              width: "100%",
              padding: 11,
              borderRadius: 6,
              border: "none",
              background: "#5865f2",
              color: "#fff",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {authLoading ? "Aguarde..." : authMode === "login" ? "Entrar" : "Criar conta"}
          </button>
        </form>
      </div>
    );
  }

  const canSend =
    (viewMode === "dm" && Boolean(activeDmId)) ||
    (viewMode === "server" && Boolean(activeChannelId));

  return (
    <div
      style={{
        height: "100vh",
        display: "grid",
        gridTemplateColumns: "72px 280px 1fr 250px",
        background: "#313338",
        color: "#f2f3f5",
        fontFamily: "system-ui, sans-serif",
      }}
    >
      {/* Faixa 1: Servidores e DMs */}
      <nav
        style={{
          background: "#1e1f22",
          padding: "10px 8px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 8,
          overflowY: "auto",
        }}
      >
        <button
          onClick={() => setViewMode("dm")}
          title="Mensagens Diretas e Amigos"
          style={{
            width: 48,
            height: 48,
            borderRadius: viewMode === "dm" ? 16 : 24,
            border: "none",
            background: viewMode === "dm" ? "#5865f2" : "#313338",
            color: "#fff",
            fontWeight: 700,
            fontSize: 12,
            cursor: "pointer",
          }}
        >
          DMs
        </button>

        <div style={{ width: 32, height: 2, background: "#35373c", margin: "2px 0" }} />

        {servers.map((srv) => {
          const selected = viewMode === "server" && activeServerId === srv.id;
          const initials = srv.name
            .split(/\s+/)
            .slice(0, 2)
            .map((w) => w[0]?.toUpperCase() || "")
            .join("");

          return (
            <button
              key={srv.id}
              onClick={() => {
                setViewMode("server");
                setActiveServerId(srv.id);
                setActiveChannelId(srv.channels[0]?.id || null);
                setServerFeedback("");
              }}
              title={srv.name}
              style={{
                width: 48,
                height: 48,
                borderRadius: selected ? 16 : 24,
                border: "none",
                background: selected ? "#23a559" : "#313338",
                color: "#fff",
                fontWeight: 700,
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              {initials || "SV"}
            </button>
          );
        })}

        <form onSubmit={handleCreateServer} style={{ width: "100%", marginTop: 6 }}>
          <input
            value={newServerName}
            onChange={(e) => setNewServerName(e.target.value)}
            placeholder="Novo srv"
            style={{
              width: "100%",
              padding: "5px 4px",
              borderRadius: 6,
              border: "none",
              background: "#2b2d31",
              color: "#fff",
              fontSize: 11,
              textAlign: "center",
              boxSizing: "border-box",
            }}
          />
          <button
            type="submit"
            style={{
              width: "100%",
              marginTop: 4,
              padding: "4px 0",
              borderRadius: 6,
              border: "none",
              background: "#383a40",
              color: "#fff",
              fontSize: 11,
              cursor: "pointer",
            }}
          >
            + Server
          </button>
        </form>
      </nav>

      {/* Faixa 2: Amigos/DMs OU Canais e Ações do Servidor */}
      <aside
        style={{
          background: "#2b2d31",
          borderRight: "1px solid #1e1f22",
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 14,
          overflowY: "auto",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>
              {viewMode === "dm" ? "Mensagens Diretas" : activeServer?.name || "Servidor"}
            </div>
            <div style={{ fontSize: 11, color: "#949ba4" }}>
              @{me?.username} · WS {wsConnected ? "online" : "conectando..."}
            </div>
          </div>
          <button
            onClick={handleLogout}
            style={{
              background: "#1e1f22",
              color: "#dbdee1",
              border: "none",
              borderRadius: 6,
              padding: "5px 8px",
              cursor: "pointer",
              fontSize: 11,
            }}
          >
            Sair
          </button>
        </div>

        {viewMode === "dm" ? (
          <>
            <form onSubmit={handleSendFriendRequest} style={{ display: "flex", gap: 6 }}>
              <input
                value={friendUsernameInput}
                onChange={(e) => setFriendUsernameInput(e.target.value)}
                placeholder="Adicionar @username"
                style={{
                  flex: 1,
                  padding: "6px 8px",
                  borderRadius: 6,
                  border: "none",
                  background: "#1e1f22",
                  color: "#fff",
                  fontSize: 12,
                }}
              />
              <button
                type="submit"
                style={{
                  padding: "6px 9px",
                  borderRadius: 6,
                  border: "none",
                  background: "#5865f2",
                  color: "#fff",
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                Add
              </button>
            </form>

            <div>
              <form onSubmit={handleSearchUsers} style={{ display: "flex", gap: 6 }}>
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar usuários..."
                  style={{
                    flex: 1,
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "none",
                    background: "#1e1f22",
                    color: "#fff",
                    fontSize: 12,
                  }}
                />
                <button
                  type="submit"
                  style={{
                    padding: "6px 9px",
                    borderRadius: 6,
                    border: "none",
                    background: "#383a40",
                    color: "#fff",
                    cursor: "pointer",
                    fontSize: 12,
                  }}
                >
                  Buscar
                </button>
              </form>

              {searchResults.length > 0 && (
                <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                  {searchResults.map((u) => (
                    <div
                      key={u.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        background: "#1e1f22",
                        padding: "5px 8px",
                        borderRadius: 6,
                        fontSize: 12,
                      }}
                    >
                      <span>@{u.username}</span>
                      <button
                        type="button"
                        onClick={() => handleOpenDmWithUser(u.id)}
                        style={{
                          background: "#23a559",
                          color: "#fff",
                          border: "none",
                          borderRadius: 4,
                          padding: "3px 7px",
                          cursor: "pointer",
                          fontSize: 11,
                        }}
                      >
                        DM
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {socialFeedback && (
              <div
                style={{
                  fontSize: 12,
                  color: "#a5b4fc",
                  background: "#1e1f22",
                  padding: 7,
                  borderRadius: 6,
                }}
              >
                {socialFeedback}
              </div>
            )}

            {incoming.length > 0 && (
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: "#949ba4", marginBottom: 6 }}>
                  PEDIDOS RECEBIDOS ({incoming.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {incoming.map((req) => (
                    <div
                      key={req.friendship_id}
                      style={{
                        background: "#1e1f22",
                        padding: 7,
                        borderRadius: 6,
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        fontSize: 12,
                      }}
                    >
                      <span>@{req.username}</span>
                      <div style={{ display: "flex", gap: 4 }}>
                        <button
                          onClick={() => handleAccept(req.friendship_id)}
                          style={{
                            background: "#23a559",
                            color: "#fff",
                            border: "none",
                            borderRadius: 4,
                            padding: "2px 6px",
                            cursor: "pointer",
                          }}
                        >
                          Aceitar
                        </button>
                        <button
                          onClick={() => handleDecline(req.friendship_id)}
                          style={{
                            background: "#da373c",
                            color: "#fff",
                            border: "none",
                            borderRadius: 4,
                            padding: "2px 6px",
                            cursor: "pointer",
                          }}
                        >
                          Recusar
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#949ba4", marginBottom: 6 }}>
                AMIGOS ({friends.length})
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {friends.map((f) => (
                  <div
                    key={f.friendship_id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      padding: "6px 8px",
                      borderRadius: 6,
                      background: "#1e1f22",
                      fontSize: 12,
                    }}
                  >
                    <div>
                      <div>{f.display_name}</div>
                      <div
                        style={{
                          fontSize: 11,
                          color: f.status === "online" ? "#23a559" : "#949ba4",
                        }}
                      >
                        @{f.username} · {f.status}
                      </div>
                    </div>
                    <button
                      onClick={() => handleOpenDmWithUser(f.id!)}
                      style={{
                        background: "#5865f2",
                        color: "#fff",
                        border: "none",
                        borderRadius: 4,
                        padding: "4px 7px",
                        cursor: "pointer",
                        fontSize: 11,
                      }}
                    >
                      DM
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#949ba4", marginBottom: 6 }}>
                CONVERSAS ({dms.length})
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {dms.map((dm) => {
                  const selected = dm.dm_channel_id === activeDmId;
                  return (
                    <button
                      key={dm.dm_channel_id}
                      onClick={() => setActiveDmId(dm.dm_channel_id)}
                      style={{
                        textAlign: "left",
                        padding: "7px 9px",
                        borderRadius: 6,
                        border: "none",
                        cursor: "pointer",
                        background: selected ? "#404249" : "transparent",
                        color: selected ? "#fff" : "#b5bac1",
                        fontSize: 13,
                      }}
                    >
                      {getDmTitle(dm)}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#949ba4", marginBottom: 6 }}>
                CANAIS DE TEXTO
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {(activeServer?.channels || []).map((ch) => {
                  const selected = ch.id === activeChannelId;
                  return (
                    <button
                      key={ch.id}
                      onClick={() => setActiveChannelId(ch.id)}
                      style={{
                        textAlign: "left",
                        padding: "7px 9px",
                        borderRadius: 6,
                        border: "none",
                        cursor: "pointer",
                        background: selected ? "#404249" : "transparent",
                        color: selected ? "#fff" : "#b5bac1",
                        fontSize: 13,
                      }}
                    >
                      # {ch.name}
                    </button>
                  );
                })}
              </div>
            </div>

            {activeServer && (
              <>
                <form onSubmit={handleCreateChannel} style={{ display: "flex", gap: 6 }}>
                  <input
                    value={newChannelName}
                    onChange={(e) => setNewChannelName(e.target.value)}
                    placeholder="novo-canal"
                    style={{
                      flex: 1,
                      padding: "6px 8px",
                      borderRadius: 6,
                      border: "none",
                      background: "#1e1f22",
                      color: "#fff",
                      fontSize: 12,
                    }}
                  />
                  <button
                    type="submit"
                    style={{
                      padding: "6px 9px",
                      borderRadius: 6,
                      border: "none",
                      background: "#5865f2",
                      color: "#fff",
                      cursor: "pointer",
                      fontSize: 12,
                    }}
                  >
                    + Canal
                  </button>
                </form>

                <form onSubmit={handleAddMember} style={{ display: "flex", gap: 6 }}>
                  <input
                    value={addMemberUsername}
                    onChange={(e) => setAddMemberUsername(e.target.value)}
                    placeholder="Add @username ao srv"
                    style={{
                      flex: 1,
                      padding: "6px 8px",
                      borderRadius: 6,
                      border: "none",
                      background: "#1e1f22",
                      color: "#fff",
                      fontSize: 12,
                    }}
                  />
                  <button
                    type="submit"
                    style={{
                      padding: "6px 9px",
                      borderRadius: 6,
                      border: "none",
                      background: "#23a559",
                      color: "#fff",
                      cursor: "pointer",
                      fontSize: 12,
                    }}
                  >
                    Add Membro
                  </button>
                </form>
              </>
            )}

            {serverFeedback && (
              <div
                style={{
                  fontSize: 12,
                  color: "#a5b4fc",
                  background: "#1e1f22",
                  padding: 7,
                  borderRadius: 6,
                }}
              >
                {serverFeedback}
              </div>
            )}

            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#949ba4", marginBottom: 6 }}>
                SERVIDORES DISPONÍVEIS
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {discoverList.map((s) => (
                  <div
                    key={s.id}
                    style={{
                      background: "#1e1f22",
                      padding: "6px 8px",
                      borderRadius: 6,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      fontSize: 12,
                    }}
                  >
                    <div>
                      <div>{s.name}</div>
                      <div style={{ fontSize: 10, color: "#949ba4" }}>{s.member_count} membros</div>
                    </div>
                    {s.is_member ? (
                      <span style={{ fontSize: 11, color: "#23a559" }}>Membro</span>
                    ) : (
                      <button
                        onClick={() => handleJoinServer(s.id)}
                        style={{
                          background: "#23a559",
                          color: "#fff",
                          border: "none",
                          borderRadius: 4,
                          padding: "3px 7px",
                          cursor: "pointer",
                          fontSize: 11,
                        }}
                      >
                        Entrar
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </aside>

      {/* Faixa 3: Área de Mensagens */}
      <main style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
        <header
          style={{
            height: 48,
            padding: "0 16px",
            borderBottom: "1px solid #1e1f22",
            display: "flex",
            alignItems: "center",
            fontWeight: 600,
          }}
        >
          {viewMode === "dm"
            ? activeDm
              ? `@ ${getDmTitle(activeDm)}`
              : "Selecione um amigo ou DM"
            : activeChannel
              ? `# ${activeChannel.name} (${activeServer?.name})`
              : "Selecione um servidor e canal de texto"}
        </header>

        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {viewMode === "dm" ? (
            !activeDmId ? (
              <div style={{ color: "#949ba4" }}>Escolha uma conversa direta para começar.</div>
            ) : dmMessages.length === 0 ? (
              <div style={{ color: "#949ba4" }}>Nenhuma mensagem ainda nesta DM.</div>
            ) : (
              dmMessages.map((m) => {
                const isMine = m.author_id === me?.id;
                return (
                  <div
                    key={m.id}
                    style={{
                      background: isMine ? "#3b4270" : "#2b2d31",
                      padding: "10px 12px",
                      borderRadius: 8,
                      maxWidth: "70%",
                      alignSelf: isMine ? "flex-end" : "flex-start",
                    }}
                  >
                    <div style={{ fontSize: 14 }}>{m.content}</div>
                    <div style={{ fontSize: 10, color: "#b5bac1", marginTop: 4 }}>
                      {new Date(m.created_at).toLocaleTimeString()}
                    </div>
                  </div>
                );
              })
            )
          ) : !activeChannelId ? (
            <div style={{ color: "#949ba4" }}>
              Crie ou entre em um servidor e selecione um canal de texto.
            </div>
          ) : channelMessages.length === 0 ? (
            <div style={{ color: "#949ba4" }}>Nenhuma mensagem ainda em #{activeChannel?.name}.</div>
          ) : (
            channelMessages.map((m) => {
              const isMine = m.author_id === me?.id;
              return (
                <div
                  key={m.id}
                  style={{
                    background: isMine ? "#3b4270" : "#2b2d31",
                    padding: "10px 12px",
                    borderRadius: 8,
                    maxWidth: "70%",
                    alignSelf: isMine ? "flex-end" : "flex-start",
                  }}
                >
                  <div style={{ fontSize: 11, fontWeight: 700, color: "#a5b4fc", marginBottom: 2 }}>
                    {m.author_display_name} (@{m.author_username})
                  </div>
                  <div style={{ fontSize: 14 }}>{m.content}</div>
                  <div style={{ fontSize: 10, color: "#b5bac1", marginTop: 4 }}>
                    {new Date(m.created_at).toLocaleTimeString()}
                  </div>
                </div>
              );
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        <form
          onSubmit={handleSendMessage}
          style={{
            padding: 12,
            borderTop: "1px solid #1e1f22",
            display: "flex",
            gap: 8,
          }}
        >
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            disabled={!canSend}
            placeholder={
              canSend
                ? viewMode === "dm"
                  ? "Enviar mensagem direta..."
                  : `Enviar mensagem em #${activeChannel?.name || "canal"}...`
                : "Selecione uma conversa ou canal primeiro"
            }
            style={{
              flex: 1,
              padding: "10px 14px",
              borderRadius: 8,
              border: "none",
              background: "#383a40",
              color: "#fff",
              fontSize: 14,
            }}
          />
          <button
            type="submit"
            disabled={!canSend || !draft.trim()}
            style={{
              padding: "0 18px",
              borderRadius: 8,
              border: "none",
              background: "#5865f2",
              color: "#fff",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Enviar
          </button>
        </form>
      </main>

      {/* Faixa 4: Painel Direito */}
      <aside
        style={{
          background: "#2b2d31",
          borderLeft: "1px solid #1e1f22",
          padding: 14,
          overflowY: "auto",
        }}
      >
        <div style={{ fontSize: 12, fontWeight: 700, color: "#949ba4", marginBottom: 10 }}>
          {viewMode === "dm" ? "PARTICIPANTES" : "SOBRE O CANAL E MEMBROS"}
        </div>
        {viewMode === "dm" ? (
          !activeDm ? (
            <div style={{ fontSize: 13, color: "#949ba4" }}>Nenhuma DM selecionada.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {otherParticipants.map((p) => (
                <div key={p.id} style={{ fontSize: 13 }}>
                  <div style={{ fontWeight: 600 }}>{p.displayName || p.username}</div>
                  <div style={{ fontSize: 11, color: "#949ba4" }}>@{p.username}</div>
                </div>
              ))}
            </div>
          )
        ) : activeChannel ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ fontSize: 13, color: "#dbdee1" }}>
              <div>Canal de texto: #{activeChannel.name}</div>
              <div style={{ fontSize: 12, color: "#949ba4", marginTop: 4 }}>
                Servidor: {activeServer?.name}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#949ba4", marginBottom: 8 }}>
                MEMBROS ({serverMembers.length})
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {serverMembers.map((member) => {
                  const isOnline = member.status === "online";
                  return (
                    <div
                      key={member.id}
                      style={{
                        background: "#1e1f22",
                        padding: "7px 9px",
                        borderRadius: 6,
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        fontSize: 12,
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600 }}>
                          {member.display_name}{" "}
                          {member.role === "owner" && (
                            <span style={{ fontSize: 10, color: "#f59e0b" }}>· dono</span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: "#949ba4" }}>@{member.username}</div>
                      </div>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          color: isOnline ? "#23a559" : "#949ba4",
                        }}
                      >
                        {isOnline ? "online" : member.status}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <div style={{ fontSize: 13, color: "#949ba4" }}>Nenhum canal ativo.</div>
        )}
      </aside>
    </div>
  );
}

export default App;