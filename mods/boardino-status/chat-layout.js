import { focused, layout, run, shared, spaces } from "herdr";

const CHAT_STACK = "boardino-native-chat";

export function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const match = findNode(child, id);
    if (match) return match;
  }
  return null;
}

function nativeChatLayout(tree, chat) {
  const main = findNode(tree, "work-main");
  const wrapper = findNode(main, "main-wrap");
  if (!wrapper || !main.children.includes(wrapper)) return false;

  // Recover layouts written by the earlier nested implementation.
  const nested = wrapper.children.findIndex((node) => node.id === CHAT_STACK);
  if (nested !== -1) {
    const original = findNode(wrapper.children[nested], "main");
    if (original) wrapper.children[nested] = original;
  }

  const rail = main.children.find((node) => node.id === "boardino-chat-tabs");
  const terminal = main.children.find((node) => node.id === "boardino-chat-terminal");
  const oldProps = rail?.content.props;
  if (!chat && !rail && !terminal) return nested !== -1;
  if (chat && wrapper.hidden && oldProps?.ownerTab === chat.tab && oldProps.chatId === chat.chatId
      && oldProps.chatName === (chat.chatName ?? "") && terminal?.content.terminal === chat.address) return false;

  main.children = main.children.filter((node) => node !== rail && node !== terminal);
  const originalHidden = rail ? oldProps.originalHidden : wrapper.hidden;
  if (!chat) {
    if (originalHidden == null) delete wrapper.hidden;
    else wrapper.hidden = originalHidden;
    return true;
  }

  wrapper.hidden = true;
  const index = main.children.indexOf(wrapper);
  main.children.splice(index + 1, 0,
    {
      id: "boardino-chat-tabs", type: "block", size: { px: 42 },
      content: { mod: "boardino-dashboard", props: {
        key: chat.key, title: chat.title ?? chat.key, nativeRail: true,
        ownerTab: chat.tab, chatId: chat.chatId, chatName: chat.chatName ?? "", agentKey: chat.agentKey ?? "",
        originalHidden: originalHidden ?? null,
      } },
    },
    { id: "boardino-chat-terminal", type: "block", content: { terminal: chat.address } },
  );
  return true;
}

function jiraChatLayout(tree, jira, chat) {
  const panel = findNode(tree, "panel-frame") ?? findNode(tree, "panel");
  const body = panel?.children.find((node) => node.id === "panel-body");
  if (!body) return false;
  const rail = panel.children.find((node) => node.id === "boardino-jira-tabs");
  const terminal = panel.children.find((node) => node.id === "boardino-jira-terminal");
  const github = panel.children.find((node) => node.id === "boardino-jira-github");
  if (!jira && !rail && !terminal && !github) return false;
  const showGitHub = Boolean(jira?.github);

  const props = jira && {
    key: jira.key, title: jira.title ?? jira.key, nativeRail: true, jiraRail: true,
    ownerTab: jira.tab ?? "", chatId: chat?.chatId ?? "", chatName: chat?.chatName ?? "", agentKey: chat?.agentKey ?? "",
    githubActive: showGitHub,
  };
  if (jira && rail && Object.entries(props).every(([key, value]) => rail.content.props?.[key] === value)
      && (terminal?.content.terminal ?? null) === (chat?.address ?? null)
      && (github?.content.props?.key ?? null) === (showGitHub ? jira.key : null)
      && Boolean(body.hidden) === Boolean(chat || showGitHub)) return false;

  panel.children = panel.children.filter((node) => node !== rail && node !== terminal && node !== github);
  if (chat || showGitHub) body.hidden = true;
  else if (terminal || github) delete body.hidden;
  if (jira) {
    panel.children.unshift({ id: "boardino-jira-tabs", type: "block", size: { px: 42 },
      content: { mod: "boardino-dashboard", props } });
    if (chat) panel.children.push({ id: "boardino-jira-terminal", type: "block", content: { terminal: chat.address } });
    if (showGitHub) panel.children.push({ id: "boardino-jira-github", type: "block",
      content: { mod: "boardino-dashboard", props: { key: jira.key, githubPane: true } } });
  }
  return true;
}

export function syncNativeChat(mounted) {
  if (shared("layout") !== "boardino") return mounted;
  const request = shared("boardino.nativeChat");
  const side = shared("boardino.jiraChat");
  const issue = shared("jira.issue");
  if (!request && !side && !issue && mounted === false) return false;
  const activeTab = focused()?.tab;
  const chat = activeTab && request?.tab === activeTab ? request : null;
  const tree = layout();
  const panel = findNode(tree, "panel");
  const body = findNode(panel, "panel-body");
  const key = typeof issue === "string" ? issue : issue?.key;
  const jiraVisible = panel && !panel.hidden && body?.active === "boardino-issue" && key;
  const sideOwner = jiraVisible && activeTab && side?.tab === activeTab && side.key === key;
  const showGitHub = jiraVisible && shared("boardino.githubIssue") === key;
  const sideChat = sideOwner && side.visible !== false && !showGitHub ? side : null;
  const dashboard = spaces().find((space) => space.active)?.tabs.find((tab) => tab.id === activeTab);
  const owner = sideOwner || chat?.key === key || dashboard?.name === `${key} Dashboard` ? activeTab : null;
  const jira = jiraVisible ? { key, title: issue?.title, tab: owner, github: showGitHub } : null;
  const centerChanged = nativeChatLayout(tree, chat);
  const sideChanged = jiraChatLayout(tree, jira, sideChat);
  if (centerChanged || sideChanged) run("layout.set", { layout: tree });
  return Boolean(chat || jira);
}
