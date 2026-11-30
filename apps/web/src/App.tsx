import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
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
const HIDDEN_MESSAGES_STORAGE_KEY = "calvos_chat_hidden_messages_v1";

type MessageWithMeta = (ChatMessage | ChannelMessage) & {
  edited_at?: string | null;
  editedAt?: string | null;
};

type DeleteScope = "dm" | "channel";

interface PendingDeleteTarget {
  scope: DeleteScope;
  messageId: string;
  contentPreview: string;
  isMine: boolean;
}

type HiddenMessagesMap = Record<string, Record<string, string[]>>;

function PencilIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}

function TrashIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </svg>
  );
}

function PlusIcon({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function getEditedTimestamp(msg: MessageWithMeta): string | null | undefined {
  return msg.edited_at ?? msg.editedAt;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m) return m;
  }
  return fallback;
}

function loadHiddenMessages(): HiddenMessagesMap {
  try {
    const raw = localStorage.getItem(HIDDEN_MESSAGES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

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
  const [isCreatingServer, setIsCreatingServer] = useState(false);
  const [isCreatingChannel, setIsCreatingChannel] = useState(false);
  const [isAddingMember, setIsAddingMember] = useState(false);
  const [newServerName, setNewServerName] = useState("");
  const [newChannelName, setNewChannelName] = useState("");
  const [addMemberUsername, setAddMemberUsername] = useState("");
  const [serverFeedback, setServerFeedback] = useState("");

  // Edição e exclusão de mensagens
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [messageActionLoadingId, setMessageActionLoadingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteTarget | null>(null);
  const [hiddenByUser, setHiddenByUser] = useState<HiddenMessagesMap>(() => loadHiddenMessages());

  const [draft, setDraft] = useState("");
  const [wsConnected, setWsConnected] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(HIDDEN_MESSAGES_STORAGE_KEY, JSON.stringify(hiddenByUser));
    } catch {
      // ignora erro de quota do localStorage
    }
  }, [hiddenByUser]);

  const hiddenDmIds = useMemo(() => {
    if (!me?.id) return new Set<string>();
    return new Set(hiddenByUser[me.id]?.dm ?? []);
  }, [hiddenByUser, me?.id]);

  const hiddenChannelIds = useMemo(() => {
    if (!me?.id) return new Set<string>();
    return new Set(hiddenByUser[me.id]?.channel ?? []);
  }, [hiddenByUser, me?.id]);

  const visibleDmMessages = useMemo(
    () => dmMessages.filter((m) => !hiddenDmIds.has(m.id)),
    [dmMessages, hiddenDmIds]
  );

  const visibleChannelMessages = useMemo(
    () => channelMessages.filter((m) => !hiddenChannelIds.has(m.id)),
    [channelMessages, hiddenChannelIds]
  );

  const activeDm = useMemo(
    () => dms.find((d: DmChannelSummary) => d.dm_channel_id === activeDmId) || null,
    [dms, activeDmId]
  );

  const activeServer = useMemo(
    () => servers.find((s: ServerItem) => s.id === activeServerId) || null,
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

  function hideMessageForMe(scope: DeleteScope, messageId: string) {
    if (!me?.id) return;
    setHiddenByUser((prev) => {
      const userEntry = prev[me.id] ?? {};
      const currentList = userEntry[scope] ?? [];
      if (currentList.includes(messageId)) return prev;
      return {
        ...prev,
        [me.id]: {
          ...userEntry,
          [scope]: [...currentList, messageId],
        },
      };
    });
    setEditingMessageId((curr) => {
      if (curr === messageId) {
        setEditingText("");
        return null;
      }
      return curr;
    });
  }

  function applyEditedDmMessage(messageId: string, content: string, editedAt?: string | null) {
    const stamp = editedAt ?? new Date().toISOString();
    setDmMessages((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? ({ ...m, content, edited_at: stamp } as ChatMessage)
          : m
      )
    );
  }

  function applyDeletedDmMessage(messageId: string) {
    setDmMessages((prev) => prev.filter((m) => m.id !== messageId));
    setEditingMessageId((curr) => {
      if (curr === messageId) {
        setEditingText("");
        return null;
      }
      return curr;
    });
  }

  function applyEditedChannelMessage(messageId: string, content: string, editedAt?: string | null) {
    const stamp = editedAt ?? new Date().toISOString();
    setChannelMessages((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? ({ ...m, content, edited_at: stamp } as ChannelMessage)
          : m
      )
    );
  }

  function applyDeletedChannelMessage(messageId: string) {
    setChannelMessages((prev) => prev.filter((m) => m.id !== messageId));
    setEditingMessageId((curr) => {
      if (curr === messageId) {
        setEditingText("");
        return null;
      }
      return curr;
    });
  }

  function startEditMessage(msg: MessageWithMeta) {
    setEditingMessageId(msg.id);
    setEditingText(msg.content);
  }

  function cancelEditMessage() {
    setEditingMessageId(null);
    setEditingText("");
  }

  function openDeleteDialog(scope: DeleteScope, msg: MessageWithMeta, isMine: boolean) {
    if (messageActionLoadingId) return;
    setPendingDelete({
      scope,
      messageId: msg.id,
      contentPreview: msg.content,
      isMine,
    });
  }

  function closeDeleteDialog() {
    if (messageActionLoadingId) return;
    setPendingDelete(null);
  }

  function closeCreateServerModal() {
    setIsCreatingServer(false);
    setNewServerName("");
  }

  async function handleSaveEditDm(messageId: string) {
    if (!token || !activeDmId || !editingText.trim() || messageActionLoadingId) return;
    const trimmed = editingText.trim();
    setMessageActionLoadingId(messageId);
    try {
      const updated = await api.editDmMessage(activeDmId, messageId, trimmed, token);
      const msgWithMeta = updated as MessageWithMeta;
      applyEditedDmMessage(
        messageId,
        msgWithMeta?.content ?? trimmed,
        getEditedTimestamp(msgWithMeta)
      );
      cancelEditMessage();
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao editar mensagem da DM."));
    } finally {
      setMessageActionLoadingId(null);
    }
  }

  async function handleDeleteDmForAll(messageId: string) {
    if (!token || !activeDmId || messageActionLoadingId) return;
    setMessageActionLoadingId(messageId);
    try {
      await api.deleteDmMessage(activeDmId, messageId, token);
      applyDeletedDmMessage(messageId);
      setPendingDelete(null);
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao excluir mensagem da DM para todos."));
    } finally {
      setMessageActionLoadingId(null);
    }
  }

  async function handleSaveEditChannel(messageId: string) {
    if (!token || !activeChannelId || !editingText.trim() || messageActionLoadingId) return;
    const trimmed = editingText.trim();
    setMessageActionLoadingId(messageId);
    try {
      const updated = await api.editChannelMessage(activeChannelId, messageId, trimmed, token);
      const msgWithMeta = updated as MessageWithMeta;
      applyEditedChannelMessage(
        messageId,
        msgWithMeta?.content ?? trimmed,
        getEditedTimestamp(msgWithMeta)
      );
      cancelEditMessage();
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao editar mensagem do canal."));
    } finally {
      setMessageActionLoadingId(null);
    }
  }

  async function handleDeleteChannelForAll(messageId: string) {
    if (!token || !activeChannelId || messageActionLoadingId) return;
    setMessageActionLoadingId(messageId);
    try {
      await api.deleteChannelMessage(activeChannelId, messageId, token);
      applyDeletedChannelMessage(messageId);
      setPendingDelete(null);
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao excluir mensagem do canal para todos."));
    } finally {
      setMessageActionLoadingId(null);
    }
  }

  function handleConfirmDeleteForMe() {
    if (!pendingDelete) return;
    hideMessageForMe(pendingDelete.scope, pendingDelete.messageId);
    setPendingDelete(null);
  }

  async function handleConfirmDeleteForAll() {
    if (!pendingDelete) return;
    if (pendingDelete.scope === "dm") {
      await handleDeleteDmForAll(pendingDelete.messageId);
    } else {
      await handleDeleteChannelForAll(pendingDelete.messageId);
    }
  }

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
      .catch((err: unknown) => {
        if (cancelled) return;
        setAuthError(getErrorMessage(err, "Falha ao validar sessão em /auth/me."));
      });

    const unsubscribe = chatSocket.onEvent((ev: any) => {
      if (ev.type === "ready") {
        setWsConnected(true);
      } else if (ev.type === "dm:new") {
        if (ev.data.dm_channel_id === activeDmIdRef.current) {
          setDmMessages((prev) =>
            prev.some((m) => m.id === ev.data.id) ? prev : [...prev, ev.data]
          );
        }
        api
          .listDms(token)
          .then((res) => setDms(res.dms))
          .catch(() => {});
      } else if (ev.type === "dm:updated" || ev.type === "dm:message:updated") {
        const dmId = ev.dmId || ev.dmChannelId || ev.data?.dm_channel_id || ev.data?.dm_id;
        const msg = ev.data?.message ?? ev.message ?? ev.data;
        if (msg?.id && (!dmId || dmId === activeDmIdRef.current)) {
          applyEditedDmMessage(msg.id, msg.content, msg.edited_at ?? msg.editedAt);
        }
      } else if (ev.type === "dm:deleted" || ev.type === "dm:message:deleted") {
        const dmId = ev.dmId || ev.dmChannelId || ev.data?.dm_channel_id || ev.data?.dm_id;
        const msgId = ev.messageId || ev.data?.messageId || ev.data?.id;
        if (msgId && (!dmId || dmId === activeDmIdRef.current)) {
          applyDeletedDmMessage(msgId);
        }
      } else if (ev.type === "channel:new") {
        if (ev.data.message.channel_id === activeChannelIdRef.current) {
          setChannelMessages((prev) =>
            prev.some((m) => m.id === ev.data.message.id) ? prev : [...prev, ev.data.message]
          );
        }
      } else if (ev.type === "channel:updated" || ev.type === "channel:message:updated") {
        const msg = ev.data?.message ?? ev.message ?? ev.data;
        const chId = ev.channelId || msg?.channel_id;
        if (msg?.id && (!chId || chId === activeChannelIdRef.current)) {
          applyEditedChannelMessage(msg.id, msg.content, msg.edited_at ?? msg.editedAt);
        }
      } else if (ev.type === "channel:deleted" || ev.type === "channel:message:deleted") {
        const chId = ev.channelId || ev.data?.channel_id;
        const msgId = ev.messageId || ev.data?.messageId || ev.data?.id;
        if (msgId && (!chId || chId === activeChannelIdRef.current)) {
          applyDeletedChannelMessage(msgId);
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
    cancelEditMessage();
    setPendingDelete(null);
    if (!token || !activeDmId || viewMode !== "dm") {
      setDmMessages([]);
      return;
    }
    api
      .getDmMessages(activeDmId, token)
      .then((res) => setDmMessages(res.messages))
      .catch((err: unknown) => console.error(err));
  }, [token, activeDmId, viewMode]);

  useEffect(() => {
    setIsCreatingChannel(false);
    setIsAddingMember(false);
    setNewChannelName("");
    setAddMemberUsername("");
    if (!token || !activeServerId || viewMode !== "server") {
      setServerMembers([]);
      return;
    }
    refreshServerMembers(token, activeServerId).catch((err: unknown) => console.error(err));
  }, [token, activeServerId, viewMode]);

  useEffect(() => {
    cancelEditMessage();
    setPendingDelete(null);
    if (!token || !activeChannelId || viewMode !== "server") {
      setChannelMessages([]);
      return;
    }
    api
      .getChannelMessages(activeChannelId, token)
      .then((res) => setChannelMessages(res.messages))
      .catch((err: unknown) => console.error(err));
  }, [token, activeChannelId, viewMode]);

  useEffect(() => {
    if (editingMessageId || pendingDelete || isCreatingServer) return;
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [visibleDmMessages, visibleChannelMessages, editingMessageId, pendingDelete, isCreatingServer]);

  async function handleAuthSubmit(e: FormEvent) {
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
    } catch (err: unknown) {
      setAuthError(getErrorMessage(err, "Falha na autenticação."));
    } finally {
      setAuthLoading(false);
    }
  }

  function handleLogout() {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);
    setActiveDmId(null);
    setActiveChannelId(null);
    setPendingDelete(null);
    setIsCreatingServer(false);
    setIsCreatingChannel(false);
    setIsAddingMember(false);
  }

  async function handleSendFriendRequest(e: FormEvent) {
    e.preventDefault();
    if (!token || !friendUsernameInput.trim()) return;
    setSocialFeedback("");
    try {
      await api.sendFriendRequest(friendUsernameInput.trim(), token);
      setFriendUsernameInput("");
      setSocialFeedback("Solicitação de amizade enviada!");
      await refreshAll(token);
    } catch (err: unknown) {
      setSocialFeedback(getErrorMessage(err, "Erro ao enviar solicitação."));
    }
  }

  async function handleSearchUsers(e: FormEvent) {
    e.preventDefault();
    if (!token || searchQuery.trim().length < 2) return;
    setSocialFeedback("");
    try {
      const res = await api.searchUsers(searchQuery.trim(), token);
      setSearchResults(res.users);
    } catch (err: unknown) {
      setSocialFeedback(getErrorMessage(err, "Erro ao buscar usuários."));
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

  async function handleCreateServer(e: FormEvent) {
    e.preventDefault();
    if (!token || newServerName.trim().length < 2) return;
    setServerFeedback("");
    try {
      const { server } = await api.createServer(newServerName.trim(), token);
      setNewServerName("");
      setIsCreatingServer(false);
      await refreshAll(token);
      setViewMode("server");
      setActiveServerId(server.id);
      setActiveChannelId(server.channels[0]?.id || null);
    } catch (err: unknown) {
      setServerFeedback(getErrorMessage(err, "Erro ao criar servidor."));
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
    } catch (err: unknown) {
      setServerFeedback(getErrorMessage(err, "Erro ao entrar no servidor."));
    }
  }

  async function handleAddMember(e: FormEvent) {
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
      setIsAddingMember(false);
      setServerFeedback(`@${member.username} adicionado ao servidor!`);
      await Promise.all([
        refreshServerMembers(token, activeServerId),
        api.discoverServers(token).then((d) => setDiscoverList(d.servers)),
      ]);
    } catch (err: unknown) {
      setServerFeedback(getErrorMessage(err, "Erro ao adicionar membro."));
    }
  }

  async function handleCreateChannel(e: FormEvent) {
    e.preventDefault();
    if (!token || !activeServerId || newChannelName.trim().length < 2) return;
    setServerFeedback("");
    try {
      const { channel } = await api.createChannel(activeServerId, newChannelName.trim(), token);
      setNewChannelName("");
      setIsCreatingChannel(false);
      await refreshAll(token);
      setActiveChannelId(channel.id);
    } catch (err: unknown) {
      setServerFeedback(getErrorMessage(err, "Erro ao criar canal."));
    }
  }

  function handleSendMessage(e: FormEvent) {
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
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao enviar mensagem."));
    }
  }

  function getDmTitle(dm: DmChannelSummary) {
    if (!me) return "DM";
    const others = dm.participants.filter((p) => p.id !== me.id);
    if (others.length === 0) return "Conversa";
    return others.map((p) => p.displayName || p.display_name || p.username).join(", ");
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

  const isDeleteModalBusy = Boolean(
    pendingDelete && messageActionLoadingId === pendingDelete.messageId
  );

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
          onClick={() => {
            setViewMode("dm");
            setIsCreatingServer(false);
          }}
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
                setIsCreatingServer(false);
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

        <button
          type="button"
          title="Criar servidor"
          aria-label="Criar servidor"
          onClick={() => {
            setNewServerName("");
            setServerFeedback("");
            setIsCreatingServer(true);
          }}
          style={{
            width: 48,
            height: 48,
            borderRadius: isCreatingServer ? 16 : 24,
            border: "none",
            background: isCreatingServer ? "#23a559" : "#313338",
            color: isCreatingServer ? "#fff" : "#23a559",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            transition: "border-radius 0.15s ease, background 0.15s ease, color 0.15s ease",
            marginTop: 2,
          }}
        >
          <PlusIcon size={20} />
        </button>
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
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {!isCreatingChannel ? (
                  <button
                    type="button"
                    onClick={() => {
                      setIsCreatingChannel(true);
                      setServerFeedback("");
                    }}
                    style={{
                      width: "100%",
                      padding: "7px 9px",
                      borderRadius: 6,
                      border: "none",
                      background: "#5865f2",
                      color: "#fff",
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                  >
                    + Criar canal
                  </button>
                ) : (
                  <form
                    onSubmit={handleCreateChannel}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      background: "#1e1f22",
                      padding: 8,
                      borderRadius: 6,
                    }}
                  >
                    <input
                      value={newChannelName}
                      onChange={(e) => setNewChannelName(e.target.value)}
                      placeholder="novo-canal"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          setIsCreatingChannel(false);
                          setNewChannelName("");
                        }
                      }}
                      style={{
                        padding: "6px 8px",
                        borderRadius: 6,
                        border: "1px solid #383a40",
                        background: "#2b2d31",
                        color: "#fff",
                        fontSize: 12,
                      }}
                    />
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="submit"
                        disabled={newChannelName.trim().length < 2}
                        style={{
                          flex: 1,
                          padding: "6px 9px",
                          borderRadius: 6,
                          border: "none",
                          background: newChannelName.trim().length < 2 ? "#2d6a46" : "#23a559",
                          color: "#fff",
                          fontSize: 12,
                          fontWeight: 600,
                          cursor: newChannelName.trim().length < 2 ? "not-allowed" : "pointer",
                        }}
                      >
                        Confirmar
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsCreatingChannel(false);
                          setNewChannelName("");
                        }}
                        style={{
                          padding: "6px 9px",
                          borderRadius: 6,
                          border: "none",
                          background: "#383a40",
                          color: "#dbdee1",
                          fontSize: 12,
                          cursor: "pointer",
                        }}
                      >
                        Cancelar
                      </button>
                    </div>
                  </form>
                )}

                {!isAddingMember ? (
                  <button
                    type="button"
                    onClick={() => {
                      setIsAddingMember(true);
                      setServerFeedback("");
                    }}
                    style={{
                      width: "100%",
                      padding: "7px 9px",
                      borderRadius: 6,
                      border: "none",
                      background: "#383a40",
                      color: "#fff",
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                  >
                    + Adicionar usuário
                  </button>
                ) : (
                  <form
                    onSubmit={handleAddMember}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      background: "#1e1f22",
                      padding: 8,
                      borderRadius: 6,
                    }}
                  >
                    <input
                      value={addMemberUsername}
                      onChange={(e) => setAddMemberUsername(e.target.value)}
                      placeholder="@username do usuário"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          setIsAddingMember(false);
                          setAddMemberUsername("");
                        }
                      }}
                      style={{
                        padding: "6px 8px",
                        borderRadius: 6,
                        border: "1px solid #383a40",
                        background: "#2b2d31",
                        color: "#fff",
                        fontSize: 12,
                      }}
                    />
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="submit"
                        disabled={!addMemberUsername.trim()}
                        style={{
                          flex: 1,
                          padding: "6px 9px",
                          borderRadius: 6,
                          border: "none",
                          background: !addMemberUsername.trim() ? "#2d6a46" : "#23a559",
                          color: "#fff",
                          fontSize: 12,
                          fontWeight: 600,
                          cursor: !addMemberUsername.trim() ? "not-allowed" : "pointer",
                        }}
                      >
                        Confirmar
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsAddingMember(false);
                          setAddMemberUsername("");
                        }}
                        style={{
                          padding: "6px 9px",
                          borderRadius: 6,
                          border: "none",
                          background: "#383a40",
                          color: "#dbdee1",
                          fontSize: 12,
                          cursor: "pointer",
                        }}
                      >
                        Cancelar
                      </button>
                    </div>
                  </form>
                )}
              </div>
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
            ) : visibleDmMessages.length === 0 ? (
              <div style={{ color: "#949ba4" }}>Nenhuma mensagem ainda nesta DM.</div>
            ) : (
              visibleDmMessages.map((m) => {
                const msg = m as MessageWithMeta;
                const ownerId = msg.author_id ?? msg.sender_id;
                const isMine = ownerId === me?.id;
                const isEditing = editingMessageId === msg.id;
                const isBusy = messageActionLoadingId === msg.id;
                const editedStamp = getEditedTimestamp(msg);

                return (
                  <div
                    key={msg.id}
                    style={{
                      background: isMine ? "#3b4270" : "#2b2d31",
                      padding: "10px 12px",
                      borderRadius: 8,
                      maxWidth: "70%",
                      alignSelf: isMine ? "flex-end" : "flex-start",
                    }}
                  >
                    {isEditing ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 220 }}>
                        <input
                          value={editingText}
                          disabled={isBusy}
                          onChange={(e) => setEditingText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleSaveEditDm(msg.id);
                            } else if (e.key === "Escape") {
                              cancelEditMessage();
                            }
                          }}
                          autoFocus
                          style={{
                            padding: "6px 8px",
                            borderRadius: 6,
                            border: "1px solid #5865f2",
                            background: "#1e1f22",
                            color: "#fff",
                            fontSize: 13,
                          }}
                        />
                        <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                          <button
                            type="button"
                            disabled={isBusy || !editingText.trim()}
                            onClick={() => void handleSaveEditDm(msg.id)}
                            style={{
                              padding: "3px 8px",
                              borderRadius: 4,
                              border: "none",
                              background: "#23a559",
                              color: "#fff",
                              fontSize: 11,
                              cursor: "pointer",
                            }}
                          >
                            Salvar
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={cancelEditMessage}
                            style={{
                              padding: "3px 8px",
                              borderRadius: 4,
                              border: "none",
                              background: "#383a40",
                              color: "#fff",
                              fontSize: 11,
                              cursor: "pointer",
                            }}
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div style={{ fontSize: 14, wordBreak: "break-word" }}>{msg.content}</div>
                    )}

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        marginTop: 6,
                      }}
                    >
                      <span style={{ fontSize: 10, color: "#b5bac1" }}>
                        {new Date(msg.created_at).toLocaleTimeString()}
                        {editedStamp ? " · editada" : ""}
                      </span>

                      {!isEditing && (
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          {isMine && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => startEditMessage(msg)}
                              title="Editar mensagem"
                              aria-label="Editar mensagem"
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                background: "rgba(30, 31, 34, 0.55)",
                                border: "none",
                                borderRadius: 4,
                                color: "#dbdee1",
                                padding: 4,
                                cursor: "pointer",
                              }}
                            >
                              <PencilIcon size={13} />
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openDeleteDialog("dm", msg, isMine)}
                            title="Excluir mensagem"
                            aria-label="Excluir mensagem"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              background: "rgba(30, 31, 34, 0.55)",
                              border: "none",
                              borderRadius: 4,
                              color: "#f87171",
                              padding: 4,
                              cursor: "pointer",
                            }}
                          >
                            <TrashIcon size={13} />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )
          ) : !activeChannelId ? (
            <div style={{ color: "#949ba4" }}>
              Crie ou entre em um servidor e selecione um canal de texto.
            </div>
          ) : visibleChannelMessages.length === 0 ? (
            <div style={{ color: "#949ba4" }}>Nenhuma mensagem ainda em #{activeChannel?.name}.</div>
          ) : (
            visibleChannelMessages.map((m) => {
              const msg = m as MessageWithMeta;
              const ownerId = msg.author_id ?? msg.sender_id;
              const isMine = ownerId === me?.id;
              const isEditing = editingMessageId === msg.id;
              const isBusy = messageActionLoadingId === msg.id;
              const editedStamp = getEditedTimestamp(msg);

              return (
                <div
                  key={msg.id}
                  style={{
                    background: isMine ? "#3b4270" : "#2b2d31",
                    padding: "10px 12px",
                    borderRadius: 8,
                    maxWidth: "70%",
                    alignSelf: isMine ? "flex-end" : "flex-start",
                  }}
                >
                  <div style={{ fontSize: 11, fontWeight: 700, color: "#a5b4fc", marginBottom: 2 }}>
                    {msg.author_display_name} (@{msg.author_username})
                  </div>

                  {isEditing ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 220 }}>
                      <input
                        value={editingText}
                        disabled={isBusy}
                        onChange={(e) => setEditingText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleSaveEditChannel(msg.id);
                          } else if (e.key === "Escape") {
                            cancelEditMessage();
                          }
                        }}
                        autoFocus
                        style={{
                          padding: "6px 8px",
                          borderRadius: 6,
                          border: "1px solid #5865f2",
                          background: "#1e1f22",
                          color: "#fff",
                          fontSize: 13,
                        }}
                      />
                      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          disabled={isBusy || !editingText.trim()}
                          onClick={() => void handleSaveEditChannel(msg.id)}
                          style={{
                            padding: "3px 8px",
                            borderRadius: 4,
                            border: "none",
                            background: "#23a559",
                            color: "#fff",
                            fontSize: 11,
                            cursor: "pointer",
                          }}
                        >
                          Salvar
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={cancelEditMessage}
                          style={{
                            padding: "3px 8px",
                            borderRadius: 4,
                            border: "none",
                            background: "#383a40",
                            color: "#fff",
                            fontSize: 11,
                            cursor: "pointer",
                          }}
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ fontSize: 14, wordBreak: "break-word" }}>{msg.content}</div>
                  )}

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      marginTop: 6,
                    }}
                  >
                    <span style={{ fontSize: 10, color: "#b5bac1" }}>
                      {new Date(msg.created_at).toLocaleTimeString()}
                      {editedStamp ? " · editada" : ""}
                    </span>

                    {!isEditing && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {isMine && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => startEditMessage(msg)}
                            title="Editar mensagem"
                            aria-label="Editar mensagem"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              background: "rgba(30, 31, 34, 0.55)",
                              border: "none",
                              borderRadius: 4,
                              color: "#dbdee1",
                              padding: 4,
                              cursor: "pointer",
                            }}
                          >
                            <PencilIcon size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openDeleteDialog("channel", msg, isMine)}
                          title="Excluir mensagem"
                          aria-label="Excluir mensagem"
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            background: "rgba(30, 31, 34, 0.55)",
                            border: "none",
                            borderRadius: 4,
                            color: "#f87171",
                            padding: 4,
                            cursor: "pointer",
                          }}
                        >
                          <TrashIcon size={13} />
                        </button>
                      </div>
                    )}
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
                  <div style={{ fontWeight: 600 }}>{p.displayName || p.display_name || p.username}</div>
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

      {/* Caixa de diálogo centralizada para criar servidor */}
      {isCreatingServer && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-server-modal-title"
          onClick={closeCreateServerModal}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.65)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 50,
          }}
        >
          <form
            onSubmit={handleCreateServer}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 380,
              background: "#2b2d31",
              border: "1px solid #1e1f22",
              borderRadius: 10,
              padding: 20,
              boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <div>
              <h2 id="create-server-modal-title" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                Criar novo servidor
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: "#b5bac1", lineHeight: 1.4 }}>
                Informe o nome do servidor e confirme para criá-lo.
              </p>
            </div>

            <input
              value={newServerName}
              onChange={(e) => setNewServerName(e.target.value)}
              placeholder="Nome do servidor"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  closeCreateServerModal();
                }
              }}
              style={{
                width: "100%",
                padding: "9px 11px",
                borderRadius: 6,
                border: "1px solid #383a40",
                background: "#1e1f22",
                color: "#fff",
                fontSize: 13,
                boxSizing: "border-box",
              }}
            />

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 4 }}>
              <button
                type="button"
                onClick={closeCreateServerModal}
                style={{
                  padding: "8px 12px",
                  borderRadius: 6,
                  border: "none",
                  background: "#1e1f22",
                  color: "#b5bac1",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={newServerName.trim().length < 2}
                style={{
                  padding: "8px 14px",
                  borderRadius: 6,
                  border: "none",
                  background: newServerName.trim().length < 2 ? "#2d6a46" : "#23a559",
                  color: "#fff",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: newServerName.trim().length < 2 ? "not-allowed" : "pointer",
                }}
              >
                Confirmar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Caixa de diálogo de exclusão */}
      {pendingDelete && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-modal-title"
          onClick={closeDeleteDialog}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.65)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 50,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 420,
              background: "#2b2d31",
              border: "1px solid #1e1f22",
              borderRadius: 10,
              padding: 20,
              boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
              display: "flex",
              flexDirection: "column",
              gap: 14,
            }}
          >
            <div>
              <h2 id="delete-modal-title" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                Excluir mensagem
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: "#b5bac1", lineHeight: 1.45 }}>
                Como você deseja excluir esta mensagem?
              </p>
            </div>

            <div
              style={{
                background: "#1e1f22",
                borderRadius: 6,
                padding: "9px 11px",
                fontSize: 13,
                color: "#dbdee1",
                wordBreak: "break-word",
                maxHeight: 90,
                overflowY: "auto",
              }}
            >
              &ldquo;{pendingDelete.contentPreview}&rdquo;
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                type="button"
                disabled={isDeleteModalBusy}
                onClick={handleConfirmDeleteForMe}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 6,
                  border: "1px solid #404249",
                  background: "#313338",
                  color: "#f2f3f5",
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: isDeleteModalBusy ? "not-allowed" : "pointer",
                  textAlign: "left",
                }}
              >
                Excluir somente para mim
              </button>

              {pendingDelete.isMine && (
                <button
                  type="button"
                  disabled={isDeleteModalBusy}
                  onClick={() => void handleConfirmDeleteForAll()}
                  style={{
                    width: "100%",
                    padding: "9px 12px",
                    borderRadius: 6,
                    border: "none",
                    background: "#da373c",
                    color: "#fff",
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: isDeleteModalBusy ? "not-allowed" : "pointer",
                    textAlign: "left",
                  }}
                >
                  {isDeleteModalBusy ? "Excluindo para todos..." : "Excluir para todos"}
                </button>
              )}

              <button
                type="button"
                disabled={isDeleteModalBusy}
                onClick={closeDeleteDialog}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 6,
                  border: "none",
                  background: "#1e1f22",
                  color: "#b5bac1",
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: isDeleteModalBusy ? "not-allowed" : "pointer",
                  marginTop: 2,
                }}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;