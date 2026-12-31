import express from "express";
import { randomInt } from "crypto";
import { db } from "../core/db";
import {
  all, and, contains, desc, emptyList, eq, exists, Filter, idOf, isId, isIn, missing, ne, notIn, or, some
} from "../core/db/query";
import { isDuplicateError, isValidationError } from "../core/db/errors";
import { withMemberAccounts } from "../core/collectionMembers";
import { findByLoginIdentifier, usernameTaken } from "../core/accounts";
import { createInvite, deleteInvite } from "../core/inviteLinks";
import { pluginKindFilter } from "../utils/visibilityHelper";
import bcrypt from "bcrypt";
import QRCode from "qrcode";
import { requireAuth, requireAdmin, requireCollectionRole } from "../middleware/authMiddleware";
import { generateUniqueSlug, generateShareToken } from "../utils/collectionHelpers";
import { BASE_URL, MAX_NAVBAR_SHORTCUTS, SUPPORTED_LANGUAGES, normalizeLanguage } from "../config/constants";
import { getInstanceSettings, saveInstanceSettings, InstanceSettingsData } from "../utils/instanceSettings";
import PRESETS from "../config/themes";

import { registry } from "../core/registry.js";
import { canRefresh, refreshPatchFor, gatherImages, pluginSources } from "../core/sources.js";
import { CARD_ASPECT_RATIOS } from "../core/customPlugin";
import { PermanentRefreshError, syncStamp, getPublicProtocol } from "../core/helpers";
import { bulkRefreshSummary } from "../core/bulkRefresh";
import { deleteItemsAndContents } from "../utils/itemHelpers";
import { cancelRequestsOf } from "../core/requests";
import { deleteNotificationsOf } from "../core/notify";
import { deleteSubscriptionsOf } from "../core/push";
import { isLocalLoginDisabled } from "../config/oidc";
import { checkForUpdate, setUpdateCheck, updateStatus } from "../core/updateCheck";
import { backupFile, backupStatus, runBackup, runBackupIfDue, saveBackupChoices } from "../core/instanceBackup";
import { AI_PROVIDERS } from "../core/ai/providers";
import { getAiConfig, getStoredAiSettings, saveAiSettings } from "../core/ai/instance";
import { isAiConfigured, resolveTestConfig } from "../core/ai/config";
import { keyHint } from "../core/ai/secret";
import { aiChat, AiError } from "../core/ai/client";
import { deleteUnusedManagedItemImages, managedItemImagesForQuery } from "../core/itemImageStorage";
import {
  copyItemImagesSoon, countExistingExternalImages, imageDownloadStatus, instanceImageDownload,
  setCollectionImageDownload, setInstanceImageDownload, startExistingImageDownload, COLLECTION_IMAGE_MODES
} from "../core/imageDownload";
import {
  collectionInfoFromForm,
  collectionInfoOf,
  MAX_COLLECTION_INFO_BODY,
  MAX_COLLECTION_INFO_IMAGES,
  MAX_COLLECTION_INFO_TITLE,
} from "../core/collectionInfo";
import { renderMarkdown } from "../core/markdown";
import { nativeLookalikesByPlugin } from "../core/pluginExtraFields";
import { alignImagesAfterRefresh } from "../core/itemImages";
import { layoutFromForm } from "../core/layout";
import { palettesFromForm, isThemeName, isThemeChoice } from "../core/theme";
import { cardLookFromForm } from "../core/cardStyle";
import { ambienceFromForm, ambienceImages } from "../core/ambience";
import { clearDraft, getDraft, setDraft, withUpdate } from "../core/lookDraft";
import { dashboardWidgets, resolveWidgets } from "../core/dashboard";
import "../core/dashboardWidgets";
import { buildPack, readPack, packUpdate, PackError, MAX_PACK_BYTES, PACK_SECTIONS } from "../core/layoutPacks";
import { LOOK_STYLES, lookStyleFields } from "../core/lookStyles";
import { requestAdminData } from "../core/routes/requestAdminRoute";
import { isMetadataLanguage, metadataLanguage } from "../core/metadataLanguage";
import { articlesFromSetting, parseSortArticles } from "../core/sortArticles";
import { reconcileSortTitles } from "../core/sortTitles";

const router = express.Router();

const createPassword = (length = 12): string => {
  const chars =
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*()_+";
  let password = "";
  for (let i = 0; i < length; i++) {
    // Drawn from the system's secure source: this is a password someone will sign in with.
    password += chars.charAt(randomInt(chars.length));
  }
  return password;
};



interface CollectionAdminData {
  allGenres: Record<string, string[]>;
  visibilitySettings: any;
  collectionDoc: any;
  members: any[];
}

interface InstanceAdminData {
  users: any[];
  blockedIps: any[];
  logs: any[];
  collections: any[];
  itemsTotal: number;
  instanceSettings: InstanceSettingsData;
  updates: Awaited<ReturnType<typeof updateStatus>>;
  backups: Awaited<ReturnType<typeof backupStatus>>;
}

/**
 * Data for the per-collection admin page (/admin): everything scoped to the
 * active collection - genres for the visibility panel, visibility settings,
 * the collection document itself and its members (user info populated).
 */
async function loadCollectionAdminData(activeCollectionId: any): Promise<CollectionAdminData> {
  // Contained items carry their holder's genres, so counting them here would just
  // repeat what the holder already contributed.
  const genreGroups = await db.items.valuesByKind(
    and(eq('collection', idOf(activeCollectionId)), missing('parent')),
    ['genre', 'genres', 'styles']
  );

  const allGenres: Record<string, string[]> = {};
  for (const [kind, genres] of Object.entries(genreGroups)) {
    const kept = genres.filter(Boolean).sort();
    if (kept.length > 0) allGenres[kind] = kept;
  }

  const visibilitySettings: any = (await db.settings.findOne(eq("collection", idOf(activeCollectionId)))) || {};
  // The hidden items themselves, in the order they were hidden, for the panel listing them
  const hiddenIds = (visibilitySettings.visibility?.hiddenItems || []).map(idOf);
  if (hiddenIds.length > 0) {
    const hidden = new Map((await db.items.find(isIn("_id", hiddenIds))).map((item: any) => [idOf(item._id), item]));
    visibilitySettings.visibility.hiddenItems = hiddenIds.map((id: string) => hidden.get(id)).filter(Boolean);
  }

  const found = await db.collections.findById(idOf(activeCollectionId));
  const collectionDoc = found ? (await withMemberAccounts([found], ["username", "email", "img", "isAdmin", "lastChange"]))[0] : null;

  const members = (collectionDoc?.members || []).filter((m: any) => m.user);

  return { allGenres, visibilitySettings, collectionDoc, members };
}

/**
 * Data for the instance admin page (/admin/instance): global users, IPs,
 * login logs and the full collections list (members populated + item counts,
 * to drive the per-collection management modal).
 */
async function loadInstanceAdminData(): Promise<InstanceAdminData> {
  const users = await db.users.find(all(), { sort: [desc("lastChange")], defaults: true });
  const blockedIps = await db.blockedIps.find(all(), { sort: [desc("createdAt")], defaults: true });
  const logs = await db.loginLogs.find(all(), { sort: [desc("timestamp")], limit: 20, defaults: true });
  const collections: any[] = await withMemberAccounts(
    await db.collections.find(all(), { sort: [desc("created_at")] }),
    ["username", "email", "img", "isAdmin"]
  );

  // Counted like the grid shows: a show with five seasons is one line and counts as one,
  // so the number here always matches what a member can count on screen.
  const counts = await db.items.countBy("collection", missing("parent"));
  const countByCollection: Record<string, number> = {};
  let itemsTotal = 0;
  for (const c of counts) {
    countByCollection[String(c.value)] = c.count;
    itemsTotal += c.count;
  }
  for (const c of collections) {
    c.itemCount = countByCollection[String(c._id)] || 0;
    // Drop membership rows whose user was deleted outside the app
    c.members = (c.members || []).filter((m: any) => m.user);
  }

  return {
    users,
    blockedIps,
    logs,
    collections,
    itemsTotal,
    instanceSettings: await getInstanceSettings(),
    updates: await updateStatus(),
    backups: await backupStatus(),
  };
}

// The message keys a redirect reports a failure with, so the banner is drawn as
// an error instead of a success.
function isErrorMessageKey(key: string | undefined): boolean {
  return !!key && (key.startsWith("error_") || key.endsWith("_error"));
}

// COLLECTION ADMIN PAGE (GET /admin) - gated on the active collection's admin role
router.get("/", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const data = await loadCollectionAdminData(res.locals.activeCollectionId);

    // Read optional message key from query and translate in the view.
    const msgKey = req.query.msg as string | undefined;

    // User-defined fields that now look like a plugin's own field, typically one the
    // plugin gained in an update. Surfaced here since nothing else would say so until
    // someone opened that plugin's customization.
    const lookalikes = nativeLookalikesByPlugin(
      res.locals.settings,
      registry.getEnabled(res.locals.settings),
      (key) => SUPPORTED_LANGUAGES.map((lng) => req.t(key, { lng })),
    );
    const fieldLookalikes = Object.entries(lookalikes).map(([pluginId, fields]) => ({
      pluginLabel: req.t(registry.get(pluginId)!.label),
      fields: fields.map((f) => ({ name: f.name, label: f.label, nativeLabel: req.t(f.nativeLabel) })),
    }));

    res.render("admin", {
      ...data,
      fieldLookalikes,
      requestAdmin: await requestAdminData(res, req.t.bind(req)),
      user: res.locals.user,
      successMessage: msgKey ? req.t(`messages.${msgKey}`) : null,
      messageIsError: isErrorMessageKey(msgKey),
      newPassword: null,
      // Share links must show a full, absolute URL (scheme + host) - a bare
      // baseUrl-relative path is not something you can scan/paste elsewhere.
      siteOrigin: `${getPublicProtocol(req)}://${req.get("host")}`,
      // Known once, server-side, from the config this page already has every reason to
      // read - no reason to make the browser ask again just to decide whether to show the card.
      aiConfigured: isAiConfigured(await getAiConfig()),
      // What the instance says about image copies, for the collection's own choice.
      instanceImageDownload: await instanceImageDownload(),
    });
  } catch (err) {
    console.error(err);
    res.status(500).send(req.t("errors.generic_server_error"));
  }
});

// INSTANCE ADMIN PAGE (GET /admin/instance): global users, all collections, IPs,
// login logs, whole-instance backup. Distinct from GET / above, which manages
// only the active collection and is reachable by a collection's own admins.
router.get("/instance", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const data = await loadInstanceAdminData();
    const msgKey = req.query.msg as string | undefined;

    res.render("admin-instance", {
      ...data,
      user: res.locals.user,
      successMessage: msgKey ? req.t(`messages.${msgKey}`) : null,
      messageIsError: isErrorMessageKey(msgKey),
      newPassword: null,
      apiKeyStatus: registry.getApiKeyStatus(),
      imageDownload: await instanceImageDownload(),
    });
  } catch (err) {
    console.error(err);
    res.status(500).send(req.t("errors.generic_server_error"));
  }
});

// Names why an account could not be created: a duplicate key names the field
// already in use, anything else falls back to a generic failure.
function userCreationErrorKey(err: any): string {
  if (isDuplicateError(err)) {
    return isDuplicateError(err, "username") ? "error_username_taken" : "error_email_taken";
  }
  if (isValidationError(err)) return "error_user_invalid";
  return "error_user_create";
}

// Add user at the INSTANCE level (POST) - creates a global account with no
// collection membership; collection admins attach members from their own page.
router.post("/add-user", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const { username, email } = req.body;
    if (await usernameTaken(username)) return res.redirect("/admin/instance?msg=error_username_taken");
    const password = createPassword();

    // Stored hashed from the start, never in clear even for a moment. The account starts in
    // the language of the admin creating it, the best guess there is until it signs in.
    await db.users.create({
      username,
      email,
      password: await bcrypt.hash(password, 10),
      language: normalizeLanguage(res.locals.user?.language),
      lastChange: new Date(),
    });

    console.log(`[ADMIN] User created: ${username} <${email}> by ${res.locals.user?.email}`);

    const data = await loadInstanceAdminData();

    res.render("admin-instance", {
      ...data,
      user: res.locals.user,
      successMessage: req.t("messages.user_created_success", { name: username }),
      newPassword: password,
      apiKeyStatus: registry.getApiKeyStatus(),
    });
  } catch (err) {
    console.error("[ADMIN] User creation error:", err);
    res.redirect(`/admin/instance?msg=${userCreationErrorKey(err)}`);
  }
});

// POST /admin/instance/backups -> the automatic backup's schedule. Turning it on writes
// the first one straight away, so the page soon shows whether the folder works.
router.post("/instance/backups", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const issue = await saveBackupChoices({ ...req.body, enabled: req.body.enabled === "on" });
    if (issue) return res.redirect(`/admin/instance?msg=${issue}#backup`);
    void runBackupIfDue();
    res.redirect("/admin/instance?msg=saved#backup");
  } catch (err) {
    console.error("[ADMIN] Backup schedule error:", err);
    res.redirect("/admin/instance?msg=generic_error#backup");
  }
});

// POST /admin/instance/backups/run -> one backup now, on or off schedule. It runs on after
// the answer: on a large instance it outlasts what a browser waits for.
router.post("/instance/backups/run", requireAuth, requireAdmin, (req: any, res: any) => {
  void runBackup();
  res.redirect("/admin/instance?msg=backup_started#backup");
});

// GET /admin/instance/backups/:file -> one of the folder's backups
router.get("/instance/backups/:file", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const file = await backupFile(req.params.file);
    if (!file) return res.status(404).render("404");
    res.download(file, req.params.file, (err: any) => {
      if (err && !res.headersSent) res.status(404).render("404");
    });
  } catch (err) {
    console.error("[ADMIN] Backup download error:", err);
    res.status(500).render("404");
  }
});

// Assign a member's home collection: the one they land in when they open the app
// (see utils/homePage.ts). The user can change it themselves from their settings;
// an admin sets it here so a new account starts somewhere sensible. Empty clears it,
// which puts the user back on whatever they last browsed.
router.post("/users/home-collection", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const { userId, collectionId } = req.body;
    if (!isId(userId)) {
      return res.redirect("/admin/instance");
    }

    if (!collectionId) {
      await db.users.updateOne(eq("_id", userId), { set: { homeCollectionId: null } });
      return res.redirect("/admin/instance?msg=home_collection_updated");
    }

    // Only a collection the user belongs to: anything else would send them, every
    // launch, somewhere the collection middleware has to heal them away from.
    const member = isId(collectionId)
      ? await db.collections.findOne(and(eq("_id", collectionId), eq("members.user", userId)), { fields: ["_id"] })
      : null;
    if (!member) {
      return res.redirect("/admin/instance?msg=error_member_not_found");
    }

    await db.users.updateOne(eq("_id", userId), { set: { homeCollectionId: member._id } });
    res.redirect("/admin/instance?msg=home_collection_updated");
  } catch (err) {
    console.error("[ADMIN] Home collection error:", err);
    res.redirect("/admin/instance?msg=generic_error");
  }
});

// Instance-wide settings (POST) - currently the member self-service collection toggle
// and its per-user quota. Stored in the InstanceSettings singleton, not in the
// per-collection Settings document.
router.post("/instance/settings", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    // Unchecked checkboxes are simply absent from the body
    const allow = req.body.allowMemberCollectionCreation === "on"
      || req.body.allowMemberCollectionCreation === "true";

    // Clamp to the schema's bounds: the number input is client-side only, a crafted
    // POST could otherwise store 0 (nobody can create) or a negative quota.
    const parsed = parseInt(req.body.maxCollectionsPerUser, 10);
    const max = Math.min(100, Math.max(1, isNaN(parsed) ? 1 : parsed));

    await saveInstanceSettings({
      allowMemberCollectionCreation: allow,
      maxCollectionsPerUser: max,
    });

    console.log(`[ADMIN] Instance settings updated by ${res.locals.user?.email}: member collection creation ${allow ? "enabled" : "disabled"} (max ${max}/user)`);
    res.redirect("/admin/instance?msg=saved");
  } catch (err) {
    console.error("[ADMIN] Instance settings error:", err);
    res.redirect("/admin/instance?msg=generic_error");
  }
});

// POST /admin/instance/updates -> the daily check for a newer release, on or off; turning
// it on checks at once, so the page already says where the instance stands
router.post("/instance/updates", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const enabled = req.body.enabled === "on";
    await setUpdateCheck(enabled);
    if (enabled) await checkForUpdate();
    res.redirect("/admin/instance?msg=saved#updates");
  } catch (err) {
    console.error("[ADMIN] Update check setting error:", err);
    res.redirect("/admin/instance?msg=generic_error#updates");
  }
});

// GET /admin/instance/ai -> current AI settings, never the key itself
router.get("/instance/ai", requireAuth, requireAdmin, async (_req: any, res: any) => {
  const config = await getAiConfig();
  res.json({
    enabled: config.enabled,
    provider: config.provider,
    baseUrl: config.baseUrl,
    model: config.model,
    visionModel: config.visionModel,
    retries: config.retries,
    hasKey: Boolean(config.apiKey),
    keyHint: keyHint(config.apiKey),
    // The panel greys its inputs out when the environment is in charge, so nobody edits
    // a value that an AI_* variable is going to override on the next read.
    fromEnv: config.fromEnv,
    configured: isAiConfigured(config),
    providers: AI_PROVIDERS.map(p => ({
      id: p.id, label: p.label, baseUrl: p.baseUrl,
      defaultModel: p.defaultModel, defaultVisionModel: p.defaultVisionModel, docsUrl: p.docsUrl
    }))
  });
});

// POST /admin/instance/ai -> save the AI settings
router.post("/instance/ai", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    await saveAiSettings({
      enabled: req.body?.enabled === true || req.body?.enabled === 'true',
      provider: String(req.body?.provider || 'openrouter'),
      baseUrl: String(req.body?.baseUrl || ''),
      model: String(req.body?.model || ''),
      visionModel: String(req.body?.visionModel || ''),
      apiKey: typeof req.body?.apiKey === 'string' ? req.body.apiKey : '',
      retries: req.body?.retries
    });
    res.json({ success: true });
  } catch (err: any) {
    console.error('[ERR] AI settings save:', err.message);
    res.status(500).json({ success: false, error: req.t('ai.err_save') });
  }
});

// POST /admin/instance/ai/test -> one real round-trip, so a bad key is found here.
// Tests the panel's current fields, not the saved config, so a key can be tried before
// committing to Save; any field left blank falls back to what's actually stored.
router.post("/instance/ai/test", requireAuth, requireAdmin, async (req: any, res: any) => {
  const stored = await getStoredAiSettings();
  const config = resolveTestConfig({
    provider: String(req.body?.provider || ''),
    baseUrl: String(req.body?.baseUrl || ''),
    model: String(req.body?.model || ''),
    visionModel: String(req.body?.visionModel || ''),
    apiKey: typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '',
    retries: req.body?.retries
  }, stored);
  if (!isAiConfigured(config)) {
    // A hosted provider other than the saved one is tested with a key typed for it: the
    // held key never leaves for another endpoint (see resolveTestConfig).
    const error = !config.apiKey && config.provider !== 'custom' ? 'ai.err_test_key_required' : 'ai.err_not_configured';
    return res.status(400).json({ success: false, error: req.t(error) });
  }
  try {
    const result = await aiChat(
      config,
      [{ role: 'user', content: 'Reply with the single word: ready' }],
      { maxTokens: 16, timeoutMs: 15000 }
    );
    res.json({ success: true, model: result.model, reply: result.text.trim().slice(0, 100) });
  } catch (err: any) {
    const status = err instanceof AiError && err.status ? err.status : 502;
    res.status(status).json({ success: false, error: err.message });
  }
});

// Create collection (POST) - instance level: only the instance admin creates collections.
router.post("/collections/create", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const name = (req.body.name || "").trim();
    if (!name) {
      return res.redirect("/admin/instance?msg=error_collection_name");
    }

    const slug = await generateUniqueSlug(name);
    await db.collections.create({
      name,
      slug,
      createdBy: req.user._id,
      isDefault: false,
      shelvesSeeded: true,
      members: [{ user: req.user._id, role: "admin" }],
    });

    res.redirect("/admin/instance?msg=collection_created");
  } catch (err) {
    console.error("Collection creation error:", err);
    res.redirect("/admin/instance?msg=error_collection_name");
  }
});

// Rename collection (POST) - a collection admin renames HIS OWN (active) collection;
// the instance admin can rename any. Slug stays stable (not used for routing).
router.post("/collections/:id/rename", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const name = (req.body.name || "").trim();
    if (!name) {
      return res.redirect("/admin?msg=error_collection_name");
    }
    if (!isId(req.params.id)) {
      return res.redirect("/admin");
    }

    const isOwnActive = String(req.params.id) === String(res.locals.activeCollectionId);
    if (!isOwnActive && !res.locals.user.isAdmin) {
      return res.redirect("/admin");
    }

    await db.collections.updateOne(eq("_id", req.params.id), { set: { name } });
    res.redirect(isOwnActive ? "/admin?msg=collection_renamed" : "/admin/instance?msg=collection_renamed");
  } catch (err) {
    console.error("Collection rename error:", err);
    res.redirect("/admin?msg=error_collection_name");
  }
});

// Delete collection (POST) - instance level, destructive cascade: removes the
// collection's items and settings. The default collection cannot be deleted.
router.post("/collections/:id/delete", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    if (!isId(req.params.id)) {
      return res.redirect("/admin/instance");
    }
    const target = await db.collections.findById(req.params.id);
    if (!target) {
      return res.redirect("/admin/instance");
    }
    if (target.isDefault) {
      return res.redirect("/admin/instance?msg=error_delete_default_collection");
    }

    // Every upload the collection holds goes with it: its items' pictures, its info page's,
    // and the background and logo of its ambience. The release below keeps any of them
    // still pointed at from elsewhere.
    const itemImages = [
      ...await managedItemImagesForQuery(eq('collection', idOf(target._id))),
      ...collectionInfoOf(target).images,
      ...ambienceImages(await db.settings.findOne(eq('collection', idOf(target._id))))
    ];
    const ofTarget = eq("collection", idOf(target._id));
    await db.items.deleteMany(ofTarget);
    await db.settings.deleteMany(ofTarget);
    // The value snapshots describe a collection that is about to stop existing, and
    // nothing else points at them: left behind they would only be unreachable rows.
    await db.priceHistory.deleteMany(ofTarget);
    // Shelves and lists only mean anything next to the items they arrange.
    await db.furniture.deleteMany(ofTarget);
    await db.lists.deleteMany(ofTarget);
    await db.requests.deleteMany(ofTarget);
    await db.requestTypes.deleteMany(ofTarget);
    await deleteNotificationsOf({ collection: target._id });
    // Users pointing at this collection self-heal to another membership on next request
    await db.users.updateMany(eq("lastActiveCollectionId", idOf(target._id)), { set: { lastActiveCollectionId: null } });
    await db.users.updateMany(eq("homeCollectionId", idOf(target._id)), { set: { homeCollectionId: null } });
    await db.collections.deleteOne(eq("_id", idOf(target._id)));
    try {
      await deleteUnusedManagedItemImages(itemImages);
    } catch (cleanupError) {
      console.warn('[ITEM IMAGE] Collection cleanup failed:', cleanupError);
    }

    res.redirect("/admin/instance?msg=collection_deleted");
  } catch (err) {
    console.error("Collection delete error:", err);
    res.redirect("/admin/instance");
  }
});

// Hand the main collection's role to another collection. That role is what the boot
// migration and an admin without any membership fall back on, and recreating it when
// missing is why its holder cannot be deleted: moving it is what frees the old one. The
// new holder is marked before the old one is cleared, so no moment is left without one.
router.post("/collections/:id/make-default", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const target = isId(req.params.id) ? await db.collections.findById(req.params.id, { fields: ["_id"] }) : null;
    if (!target) return res.redirect("/admin/instance");
    await db.collections.updateOne(eq("_id", idOf(target._id)), { set: { isDefault: true } });
    await db.collections.updateMany(and(eq("isDefault", true), ne("_id", idOf(target._id))), { set: { isDefault: false } });
    console.log(`[ADMIN] Main collection moved to ${target._id} by ${res.locals.user?.email}`);
    res.redirect("/admin/instance?msg=default_collection_changed");
  } catch (err) {
    console.error("Main collection change error:", err);
    res.redirect("/admin/instance");
  }
});

// ============ INSTANCE-LEVEL MEMBER MANAGEMENT (any collection by :id) ============
// The instance admin manages any collection's members straight from /admin/instance.

router.post("/instance/collections/:id/members/add", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const { userId } = req.body;
    const role = ["admin", "editor", "viewer"].includes(req.body.role) ? req.body.role : "viewer";
    if (!isId(req.params.id) || !isId(userId)) {
      return res.redirect("/admin/instance");
    }

    const target = await db.users.findById(userId, { fields: ["_id", "lastActiveCollectionId"] });
    if (!target) return res.redirect("/admin/instance?msg=error_member_not_found");

    const already = await db.collections.exists(and(eq("_id", req.params.id), eq("members.user", userId)));
    if (already) return res.redirect("/admin/instance?msg=error_member_exists");

    await db.collections.updateOne(eq("_id", req.params.id), { addToSet: { members: { user: userId, role } } });
    // Give homeless users a landing collection right away
    if (!target.lastActiveCollectionId) {
      await db.users.updateOne(eq("_id", userId), { set: { lastActiveCollectionId: req.params.id } });
    }

    res.redirect("/admin/instance?msg=member_added");
  } catch (err) {
    console.error("Instance member add error:", err);
    res.redirect("/admin/instance?msg=error_member");
  }
});

router.post("/instance/collections/:id/members/role", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const { userId } = req.body;
    const role = ["admin", "editor", "viewer"].includes(req.body.role) ? req.body.role : null;
    if (!role || !isId(req.params.id) || !isId(userId)) {
      return res.redirect("/admin/instance");
    }

    await db.collections.updateListRecord(eq("_id", req.params.id), { list: "members", where: { user: userId }, set: { role } });
    res.redirect("/admin/instance?msg=member_role_updated");
  } catch (err) {
    console.error("Instance member role error:", err);
    res.redirect("/admin/instance?msg=error_member");
  }
});

router.post("/instance/collections/:id/members/remove", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const { userId } = req.body;
    if (!isId(req.params.id) || !isId(userId)) {
      return res.redirect("/admin/instance");
    }

    await clearMembership(req.params.id, userId);

    res.redirect("/admin/instance?msg=member_removed");
  } catch (err) {
    console.error("Instance member remove error:", err);
    res.redirect("/admin/instance?msg=error_member");
  }
});

// ============ COLLECTION MEMBERS (collection-admin scope) ============

const MEMBER_ROLES = ["admin", "editor", "viewer"];

/** The active collection of the request, as a filter. */
function activeCollection(res: any): Filter {
  return eq("_id", idOf(res.locals.activeCollectionId));
}

/**
 * Takes a member out of a collection, and out of the account's pointers to it: the
 * collection it last browsed and its home collection, which would otherwise keep
 * sending it somewhere it can no longer enter.
 */
async function clearMembership(collectionId: string, userId: string): Promise<void> {
  // What was still open with them there can no longer go anywhere.
  await cancelRequestsOf(userId, collectionId);
  await db.collections.updateOne(eq("_id", collectionId), { pull: { members: eq("user", userId) } });
  await db.users.updateOne(and(eq("_id", userId), eq("lastActiveCollectionId", collectionId)), { set: { lastActiveCollectionId: null } });
  await db.users.updateOne(and(eq("_id", userId), eq("homeCollectionId", collectionId)), { set: { homeCollectionId: null } });
}

/** True if the collection keeps at least one 'admin' member besides `excludedUserId`. */
function hasAnotherCollectionAdmin(collectionDoc: any, excludedUserId: any): boolean {
  return (collectionDoc?.members || []).some(
    (m: any) => m.role === "admin" && String(m.user) !== String(excludedUserId),
  );
}

// Create a NEW instance user directly as a member of the active collection.
router.post("/members/create", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const { username, email } = req.body;
    const role = MEMBER_ROLES.includes(req.body.role) ? req.body.role : "viewer";
    if (await usernameTaken(username)) return res.redirect("/admin?msg=error_username_taken");
    const password = createPassword();

    // Same language as the admin creating it, as on the instance page. Hashed before it is
    // stored, as on the instance page.
    const newUser = await db.users.create({
      username,
      email,
      password: await bcrypt.hash(password, 10),
      language: normalizeLanguage(res.locals.user?.language),
      lastChange: new Date(),
    });

    await db.collections.updateOne(activeCollection(res), { addToSet: { members: { user: newUser._id, role } } });
    await db.users.updateOne(eq("_id", idOf(newUser._id)), { set: { lastActiveCollectionId: res.locals.activeCollectionId } });

    const data = await loadCollectionAdminData(res.locals.activeCollectionId);
    res.render("admin", {
      ...data,
      requestAdmin: await requestAdminData(res, req.t.bind(req)),
      user: res.locals.user,
      successMessage: req.t("messages.user_created_success", { name: username }),
      newPassword: password,
      siteOrigin: `${getPublicProtocol(req)}://${req.get("host")}`,
    });
  } catch (err) {
    console.error("Member creation error:", err);
    res.redirect(`/admin?msg=${userCreationErrorKey(err)}`);
  }
});

// Invite an EXISTING instance user into the active collection (by email or username).
router.post("/members/invite", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const identifier = (req.body.identifier || "").trim();
    const role = MEMBER_ROLES.includes(req.body.role) ? req.body.role : "viewer";
    if (!identifier) return res.redirect("/admin?msg=error_member_not_found");

    const target: any = await findByLoginIdentifier(identifier);
    if (!target) return res.redirect("/admin?msg=error_member_not_found");

    const already = await db.collections.exists(and(activeCollection(res), eq("members.user", idOf(target._id))));
    if (already) return res.redirect("/admin?msg=error_member_exists");

    await db.collections.updateOne(activeCollection(res), { addToSet: { members: { user: target._id, role } } });

    res.redirect("/admin?msg=member_added");
  } catch (err) {
    console.error("Member invite error:", err);
    res.redirect("/admin?msg=error_member");
  }
});

// Invite links: a single-use link that lets someone create their own account (or bring
// the one they have) and join the active collection with the chosen role.
router.post("/members/invite-links/create", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    await createInvite(activeCollection(res), { role: req.body.role, days: req.body.days, createdBy: req.user._id });
    res.redirect("/admin?msg=invite_link_created#members");
  } catch (err) {
    console.error("Invite link create error:", err);
    res.redirect("/admin?msg=error_invite_link#members");
  }
});

router.post("/members/invite-links/:token/delete", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const removed = await deleteInvite(activeCollection(res), String(req.params.token));
    res.redirect(removed ? "/admin?msg=invite_link_deleted#members" : "/admin?msg=error_invite_link#members");
  } catch (err) {
    console.error("Invite link delete error:", err);
    res.redirect("/admin?msg=error_invite_link#members");
  }
});

// Change a member's role. One cannot change one's OWN role (another admin must),
// and the last collection admin cannot be demoted.
router.post("/members/role", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const { userId } = req.body;
    const role = MEMBER_ROLES.includes(req.body.role) ? req.body.role : null;
    if (!role || !isId(userId)) return res.redirect("/admin");

    if (String(userId) === String(req.user._id)) {
      return res.redirect("/admin?msg=error_self_role");
    }

    const coll = await db.collections.findById(idOf(res.locals.activeCollectionId));
    const member = (coll?.members || []).find((m: any) => String(m.user) === String(userId));
    if (!member) return res.redirect("/admin?msg=error_member_not_found");

    if (member.role === "admin" && role !== "admin" && !hasAnotherCollectionAdmin(coll, userId)) {
      return res.redirect("/admin?msg=error_last_admin");
    }

    await db.collections.updateListRecord(activeCollection(res), { list: "members", where: { user: userId }, set: { role } });
    res.redirect("/admin?msg=member_role_updated");
  } catch (err) {
    console.error("Member role error:", err);
    res.redirect("/admin?msg=error_member");
  }
});

// Remove a member from the active collection. The last collection admin cannot leave.
router.post("/members/remove", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const { userId } = req.body;
    if (!isId(userId)) return res.redirect("/admin");

    const coll = await db.collections.findById(idOf(res.locals.activeCollectionId));
    const member = (coll?.members || []).find((m: any) => String(m.user) === String(userId));
    if (!member) return res.redirect("/admin?msg=error_member_not_found");

    if (member.role === "admin" && !hasAnotherCollectionAdmin(coll, userId)) {
      return res.redirect("/admin?msg=error_last_admin");
    }

    // If they were browsing this collection, let the middleware pick another one
    await clearMembership(idOf(res.locals.activeCollectionId), userId);

    res.redirect("/admin?msg=member_removed");
  } catch (err) {
    console.error("Member remove error:", err);
    res.redirect("/admin?msg=error_member");
  }
});

/**
 * Gives an account a new password and takes it back from whoever else was in it: their
 * sessions, the devices they get notifications on, and the SSO identity linked to it,
 * which may be theirs. The owner links their own again from the settings. The identity
 * stays where SSO is the only way in, or the account would be left with none.
 */
async function giveNewPassword(userId: any): Promise<string> {
  const password = createPassword();
  await db.users.updateOne(eq("_id", idOf(userId)), {
    set: { password: await bcrypt.hash(password, 10), lastChange: new Date() },
    unset: isLocalLoginDisabled() ? [] : ["oidc"],
  });
  await deleteSubscriptionsOf(userId);
  return password;
}

// Reset a member's password. Refused when the target is the instance admin OR
// belongs to any other collection: resetting a shared user's password would let
// this collection's admin impersonate them and take over their roles elsewhere.
router.post("/members/reset-password", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const { userId } = req.body;
    if (!isId(userId)) return res.redirect("/admin");

    const isMember = await db.collections.exists(and(activeCollection(res), eq("members.user", userId)));
    const target: any = await db.users.findById(userId);
    if (!isMember || !target || target.isAdmin) {
      return res.redirect("/admin?msg=error_member_not_found");
    }

    const otherMembership = await db.collections.exists(and(
      ne("_id", idOf(res.locals.activeCollectionId)),
      eq("members.user", userId)
    ));
    if (otherMembership && !res.locals.user.isAdmin) {
      return res.redirect("/admin?msg=error_shared_member_reset");
    }

    const password = await giveNewPassword(userId);

    const data = await loadCollectionAdminData(res.locals.activeCollectionId);
    res.render("admin", {
      ...data,
      requestAdmin: await requestAdminData(res, req.t.bind(req)),
      user: res.locals.user,
      // A name is a value, not markup: the view escapes it on the way out, and letting
      // i18next escape it first would print the entities instead of the apostrophe.
      successMessage: req.t("messages.password_reset_success", {
        name: target.username,
        interpolation: { escapeValue: false },
      }),
      newPassword: password,
      siteOrigin: `${getPublicProtocol(req)}://${req.get("host")}`,
    });
  } catch (err) {
    console.error("Member reset error:", err);
    res.redirect("/admin?msg=error_member");
  }
});

// ============ COLLECTION SHARING (collection-admin scope) ============
// Public, account-free read-only browsing via routes/shareRoutes.ts. A collection can
// have several independent links at once (e.g. one scoped to Vinyls, one to CDs) -
// each with its own token, so disabling/regenerating/deleting one never touches
// the others.

/**
 * Builds a shareLinks[].scope array from a create/edit submission. Checking no type
 * boxes at all means "whole collection" - there is no separate on/off toggle for
 * scope itself. A format checked without its type box (e.g. JS failed to auto-check
 * it - see the checkbox script in views/admin.ejs) still counts: the type is implied
 * by having any format selected under it, so a submission is never silently dropped.
 */
function parseShareScope(body: any): { pluginId: string; formats: string[] }[] {
  const rawTypes = body.scopeTypes;
  const checkedTypes: string[] = Array.isArray(rawTypes) ? rawTypes : rawTypes ? [rawTypes] : [];

  const impliedTypes = Object.keys(body)
    .filter((k) => k.startsWith("scopeFormats_"))
    .filter((k) => (Array.isArray(body[k]) ? body[k].length > 0 : !!body[k]))
    .map((k) => k.slice("scopeFormats_".length));

  const selectedTypes = [...new Set([...checkedTypes, ...impliedTypes])];

  return selectedTypes
    .map((id: string) => {
      const plugin = registry.get(id);
      if (!plugin) return null;

      const rawFormats = body[`scopeFormats_${id}`];
      const submitted: string[] = Array.isArray(rawFormats) ? rawFormats : rawFormats ? [rawFormats] : [];
      const validFormats = new Set((plugin.formats || []).map((f: any) => f.value));
      const formats = submitted.filter((f: string) => validFormats.has(f));

      return { pluginId: id, formats };
    })
    .filter((entry): entry is { pluginId: string; formats: string[] } => !!entry);
}

// The share links page: every link of the collection with what it opens to, and the
// sheets that create and edit them. The actions below all come back here.
router.get("/sharing", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const collectionDoc = await db.collections.findById(idOf(res.locals.activeCollectionId));
    res.render("sharing", {
      collectionDoc,
      // Absolute, as on the admin page: a baseUrl-relative path cannot be pasted elsewhere.
      siteOrigin: `${getPublicProtocol(req)}://${req.get("host")}`,
      user: res.locals.user,
    });
  } catch (err) {
    console.error("Sharing page error:", err);
    res.redirect("/admin?msg=error_share");
  }
});

// Create a new share link with the submitted scope (and optional label).
router.post("/share/create", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const label = String(req.body.label || "").trim().slice(0, 60);
    const scope = parseShareScope(req.body);
    const wishlist = req.body.wishlist === "1";

    await db.collections.updateOne(activeCollection(res), { push: { shareLinks: { token: generateShareToken(), label, enabled: true, scope, wishlist } } });
    res.redirect("/admin/sharing?msg=share_link_created");
  } catch (err) {
    console.error("Share create error:", err);
    res.redirect("/admin/sharing?msg=error_share");
  }
});

// Flip one link's enabled state (disabling keeps its token - re-enabling reuses the
// same link/QR code instead of forcing a reprint).
router.post("/share/:token/toggle", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const coll: any = await db.collections.findById(idOf(res.locals.activeCollectionId), { fields: ["shareLinks"] });
    const link = (coll?.shareLinks || []).find((l: any) => l.token === req.params.token);
    if (!link) return res.redirect("/admin/sharing?msg=error_share");

    await db.collections.updateListRecord(activeCollection(res), {
      list: "shareLinks", where: { token: req.params.token }, set: { enabled: !link.enabled }
    });
    res.redirect(`/admin/sharing?msg=${link.enabled ? "share_disabled" : "share_enabled"}`);
  } catch (err) {
    console.error("Share toggle error:", err);
    res.redirect("/admin/sharing?msg=error_share");
  }
});

// Update an existing link's scope, label and wishlist choice in place.
router.post("/share/:token/scope", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const label = String(req.body.label || "").trim().slice(0, 60);
    const scope = parseShareScope(req.body);
    // An unticked box sends nothing, which closes the wishlist again.
    const wishlist = req.body.wishlist === "1";

    const result = await db.collections.updateListRecord(activeCollection(res), {
      list: "shareLinks", where: { token: req.params.token }, set: { scope, label, wishlist }
    });
    if (result.matched === 0) return res.redirect("/admin/sharing?msg=error_share");
    res.redirect("/admin/sharing?msg=share_scope_updated");
  } catch (err) {
    console.error("Share scope error:", err);
    res.redirect("/admin/sharing?msg=error_share");
  }
});

// Rotate a link's token - instantly invalidates whatever URL/QR code is already out
// there, without touching this collection's other links.
router.post("/share/:token/regenerate", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const result = await db.collections.updateListRecord(activeCollection(res), {
      list: "shareLinks", where: { token: req.params.token }, set: { token: generateShareToken(), enabled: true }
    });
    if (result.matched === 0) return res.redirect("/admin/sharing?msg=error_share");
    res.redirect("/admin/sharing?msg=share_regenerated");
  } catch (err) {
    console.error("Share regenerate error:", err);
    res.redirect("/admin/sharing?msg=error_share");
  }
});

// Remove a link entirely.
router.post("/share/:token/delete", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    // The token is named in the filter as well as in the $pull, the way the routes above
    // do it: a token belonging to another collection would otherwise pull nothing while
    // still reporting a success, since the schema's timestamps count every update as a
    // modification whether or not anything came out of the array.
    const result = await db.collections.updateOne(
      and(activeCollection(res), eq("shareLinks.token", req.params.token)),
      { pull: { shareLinks: eq("token", req.params.token) } }
    );
    if (result.matched === 0) return res.redirect("/admin/sharing?msg=error_share");
    res.redirect("/admin/sharing?msg=share_link_deleted");
  } catch (err) {
    console.error("Share delete error:", err);
    res.redirect("/admin/sharing?msg=error_share");
  }
});

// Server-rendered QR PNG so a link's token never has to be handed to a
// third-party QR-image API - it stays entirely within this instance.
router.get("/share/:token/qr.png", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    // $elemMatch, because a collection holds several links: named separately, the two
    // conditions can be met by two different ones, and the QR of a link someone just
    // disabled would keep being served as long as any other link is still on.
    const coll = await db.collections.exists(and(
      activeCollection(res),
      some("shareLinks", and(eq("token", req.params.token), eq("enabled", true)))
    ));
    if (!coll) return res.status(404).send(req.t("errors.not_found"));

    const url = `${getPublicProtocol(req)}://${req.get("host")}${BASE_URL}/share/${req.params.token}`;
    const png = await QRCode.toBuffer(url, { type: "png", width: 320, margin: 1 });
    res.set("Content-Type", "image/png");
    res.send(png);
  } catch (err) {
    console.error("Share QR error:", err);
    res.status(500).send(req.t("errors.generic_server_error"));
  }
});

// ============ INSTANCE USERS ============

// Reset password (POST)
router.post("/reset-password", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const { userId } = req.body;
    const userToUpdate = await db.users.findById(userId);

    // Instance admins are peers: none may reset another instance admin's
    // password (that would let them hijack the account). Resetting your own is
    // still allowed.
    if (
      userToUpdate &&
      userToUpdate.isAdmin &&
      userToUpdate._id.toString() !== res.locals.user._id.toString()
    ) {
      return res.redirect("/admin/instance?msg=reset_admin_error");
    }

    if (userToUpdate) {
      const password = await giveNewPassword(userId);

      // Reload data for the view after change.
      const data = await loadInstanceAdminData();

      res.render("admin-instance", {
        ...data,
        user: res.locals.user,
        successMessage: req.t("messages.password_reset_success", {
          name: userToUpdate.username,
          interpolation: { escapeValue: false },
        }),
        newPassword: password,
        apiKeyStatus: registry.getApiKeyStatus(),
      });
    } else {
      res.redirect("/admin/instance");
    }
  } catch (err) {
    console.error(err);
    res.redirect("/admin");
  }
});

// Delete user (POST) - instance level; also drops every collection membership.
router.post("/delete-user", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    if (req.body.userId === res.locals.user._id.toString())
      return res.redirect("/admin/instance?msg=delete_self_error");
    // Instance admins are peers: none may delete another instance admin.
    const target = await db.users.findById(req.body.userId);
    if (target && target.isAdmin)
      return res.redirect("/admin/instance?msg=delete_admin_error");
    if (target) {
      await cancelRequestsOf(target._id);
      await deleteNotificationsOf({ user: target._id });
      await deleteSubscriptionsOf(target._id);
    }
    await db.users.deleteOne(eq("_id", req.body.userId));
    await db.collections.updateMany(all(), { pull: { members: eq("user", req.body.userId) } });
    console.log(`[ADMIN] User deleted: ${req.body.userId} by ${res.locals.user?.email}`);
    res.redirect("/admin/instance?msg=user_deleted");
  } catch (err) {
    console.error("[ADMIN] User deletion error:", err);
    res.redirect("/admin/instance");
  }
});

router.post("/block-ip", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    const { ipAddress } = req.body;
    const exists = await db.blockedIps.exists(eq("ip", ipAddress));
    if (!exists) await db.blockedIps.create({ ip: ipAddress });
    console.log(`[ADMIN] IP blocked: ${ipAddress} by ${res.locals.user?.email}${exists ? ' (already blocked)' : ''}`);
    res.redirect("/admin/instance?msg=ip_blocked");
  } catch (err) {
    console.error("[ADMIN] block-ip error:", err);
    res.redirect("/admin/instance");
  }
});

router.post("/unblock-ip", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    await db.blockedIps.deleteOne(eq("_id", req.body.ipId));
    console.log(`[ADMIN] IP unblocked: ${req.body.ipId} by ${res.locals.user?.email}`);
    res.redirect("/admin/instance?msg=ip_unblocked");
  } catch (err) {
    console.error("[ADMIN] unblock-ip error:", err);
    res.redirect("/admin/instance");
  }
});

// Delete the N most recent login logs (instance level, JSON API like delete-last-items).
router.post("/delete-last-logs", requireAuth, requireAdmin, async (req: any, res: any) => {
  const n = parseInt(req.body.count);
  if (!n || n < 1) return res.status(400).json({ error: "Invalid count" });

  try {
    const logs = await db.loginLogs.find(all(), { sort: [desc("timestamp")], limit: n, fields: ["_id"] });
    const deleted = await db.loginLogs.deleteMany(isIn("_id", logs.map((l: any) => idOf(l._id))));
    res.json({ deleted });
  } catch (err: any) {
    console.error("[ERR] delete-last-logs:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// COLLECTION INFO PAGE EDITOR (see core/collectionInfo.ts). The page it writes is
// served by core/routes/collectionInfoRoute.ts and is readable by share visitors, so
// only a collection admin gets to write it.
router.get("/collection-info", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const collection = await db.collections.findById(idOf(res.locals.activeCollectionId));
    if (!collection) return res.redirect("/admin");

    const info = collectionInfoOf(collection);
    res.render("admin-collection-info", {
      user: res.locals.user,
      collectionName: (collection as any).name,
      info,
      infoHtml: renderMarkdown(info.body),
      maxTitle: MAX_COLLECTION_INFO_TITLE,
      maxBody: MAX_COLLECTION_INFO_BODY,
      maxImages: MAX_COLLECTION_INFO_IMAGES,
      successMessage: req.query.msg ? req.t(`messages.${req.query.msg}`) : null,
    });
  } catch (err) {
    console.error("[ERR] Collection info editor:", err);
    res.status(500).send(req.t("errors.generic_server_error"));
  }
});

router.post("/collection-info", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const collectionId = res.locals.activeCollectionId;
    const previous = collectionInfoOf(await db.collections.findById(idOf(collectionId)));
    const info = collectionInfoFromForm(req.body);

    await db.collections.updateOne(eq("_id", idOf(collectionId)), { set: { info: { ...info, updated_at: new Date() } } });

    // An upload dropped from the page is nothing's image any more. The release is
    // guarded against every other reference (items, other collections), so a picture
    // used twice stays where it is.
    const removed = previous.images.filter(image => !info.images.includes(image));
    if (removed.length > 0) {
      try {
        await deleteUnusedManagedItemImages(removed);
      } catch (cleanupError) {
        console.warn("[COLLECTION INFO] Image cleanup failed:", cleanupError);
      }
    }

    res.redirect("/admin/collection-info?msg=saved");
  } catch (err) {
    console.error("[ERR] Collection info save:", err);
    res.status(500).send(req.t("errors.generic_server_error"));
  }
});

// Live preview of the editor's text. Rendered here rather than in the browser so the
// preview and the page itself can never drift apart: both read core/markdown.ts.
router.post("/collection-info/preview", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  const body = typeof req.body?.body === "string" ? req.body.body : "";
  res.json({ html: renderMarkdown(body.slice(0, MAX_COLLECTION_INFO_BODY)) });
});

router.get("/personnalisation", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    // The studio picks up where its admin left off: a draft still in the session is what
    // the form opens on, and what the preview shows.
    const draft = getDraft(req, res.locals.activeCollectionId);
    const settings = draft ? withUpdate(res.locals.settings, draft) : res.locals.settings;
    // The home page as it stands, for the studio's list of its widgets.
    const widgetEnv = { settings: res.locals.settings, registry: res.locals.registry, t: res.locals.t };
    const widgetTypes = Object.fromEntries(dashboardWidgets.getAll().map(w => [w.type, { label: req.t(w.label), icon: w.icon }]));
    res.render("personnalisation", {
      settings,
      // What is saved, so the studio can count what the draft changes.
      savedSettings: res.locals.settings,
      hasDraft: Boolean(draft),
      widgetTypes,
      homeWidgets: resolveWidgets(widgetEnv).map(w => ({ type: w.type, size: w.size })),
      // The page the preview opens on, a path of this instance only. Browsers drop tabs and
      // newlines from an address, so "/<tab>/host" would read as "//host": no whitespace,
      // control character or backslash passes.
      startPage: typeof req.query.page === "string" && /^\/(?![\/\\])[^\s\x00-\x1f\\]*$/.test(req.query.page) ? req.query.page : "/dashboard",
      startArrange: req.query.arrange === "1",
      maxShortcuts: MAX_NAVBAR_SHORTCUTS,
      presets: PRESETS,
      lookStyles: LOOK_STYLES.map(look => ({ ...look, fields: lookStyleFields(look) })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).send("ERR");
  }
});

/**
 * The settings update a Personnalisation form describes. Shared by the studio's draft,
 * which previews it, and the save that publishes it, so what was previewed is exactly
 * what gets written.
 */
function personnalisationUpdate(body: any): Record<string, any> {
  const { homePreset, navbarShortcuts, statsWidgets, aspectRatioClass } = body || {};
  const asList = (value: any) => (Array.isArray(value) ? value : value ? [value] : []);

  const validFastAdd = [""].concat(
    registry.getAll().flatMap(p => (p.fastAddOptions || []).map(o => o.value))
  );
  const fastAdd = validFastAdd.includes(body.fastAdd) ? body.fastAdd : "";

  // Ends up in a class attribute on every card, so only the offered frames pass.
  const cardAspect = (CARD_ASPECT_RATIOS as readonly string[]).includes(aspectRatioClass)
    ? aspectRatioClass
    : "aspect-square";

  const update: Record<string, any> = {
    aspectRatioClass: cardAspect,
    navbarShortcuts: asList(navbarShortcuts).map(String),
    statsWidgets: asList(statsWidgets).map(String),
    fastAdd,
    instantAdd: body.instantAdd === "on",
    layout: layoutFromForm(body),
  };
  // Colour presets by name only, or the collection's own palettes, whose colours are
  // checked one by one (core/theme.ts): each one lands in a style block on every page.
  // An item type may also follow the home page's.
  if (isThemeName(homePreset)) update["theme.home.preset"] = homePreset;
  for (const p of registry.getAll()) {
    const preset = body[`${p.collectionType}Preset`];
    if (isThemeChoice(preset)) update[`theme.${p.collectionType}.preset`] = preset;
  }
  update.customThemes = palettesFromForm(body);
  update.cards = cardLookFromForm(body);
  update.ambience = ambienceFromForm(body);
  return update;
}

// Publishes the studio's form, drops the draft it was previewed from, and leaves the
// studio for the home page.
router.post(
  "/personnalisation/save",
  requireAuth,
  requireCollectionRole("admin"),
  async (req: any, res: any) => {
    try {
      await db.settings.updateOne(eq("collection", idOf(res.locals.activeCollectionId)), { set: personnalisationUpdate(req.body) }, { upsert: true });
      clearDraft(req);
      res.redirect("/dashboard");
    } catch (err) {
      console.error("[ERR] perso save", err);
      res.status(500).send("[ERR] perso save failed.");
    }
  },
);

// The studio's draft: what the preview shows until it is published or thrown away.
router.post("/personnalisation/draft", requireAuth, requireCollectionRole("admin"), (req: any, res: any) => {
  setDraft(req, res.locals.activeCollectionId, personnalisationUpdate(req.body));
  res.json({ success: true });
});

router.post("/personnalisation/draft/discard", requireAuth, requireCollectionRole("admin"), (req: any, res: any) => {
  clearDraft(req);
  res.json({ success: true });
});

// ---- Look packs (core/layoutPacks.ts) ------------------------------------------

function packEnv(res: any) {
  return { settings: res.locals.settings, registry: res.locals.registry, t: res.locals.t, currency: res.locals.user?.currency };
}

function readPostedPack(req: any, res: any) {
  const raw = req.body?.pack;
  if (JSON.stringify(raw ?? null).length > MAX_PACK_BYTES) throw new PackError("perso.pack_error_size");
  return readPack(raw, packEnv(res), Object.keys(PRESETS), registry.getAll().map(p => p.collectionType));
}

// The collection's saved look as a file.
router.get("/personnalisation/pack", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const name = (typeof req.query.name === "string" && req.query.name.trim()) || res.locals.activeCollection?.name || "DVinyl";
    const pack = buildPack(res.locals.settings, name);
    const slug = String(name).normalize("NFKD").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 40) || "look";
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="dvinyl-look-${slug}.json"`);
    res.send(JSON.stringify(pack, null, 2));
  } catch (err) {
    console.error("[ERR] pack export", err);
    res.status(500).send("ERR");
  }
});

// What a pack file holds, before anything is applied.
router.post("/personnalisation/pack/read", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const { name, exportedAt, parts } = readPostedPack(req, res);
    res.json({
      success: true,
      name,
      exportedAt,
      sections: {
        layout: Boolean(parts.layout),
        colors: parts.colors ? Object.keys(parts.colors).length : 0,
        cards: Boolean(parts.cards || parts.cardLook),
        ambience: Boolean(parts.ambience),
        home: parts.home ? parts.home.length : null
      }
    });
  } catch (err: any) {
    if (err instanceof PackError) return res.status(400).json({ success: false, error: req.t(err.message) });
    console.error("[ERR] pack read", err);
    res.status(500).json({ success: false, error: req.t("errors.generic_server_error") });
  }
});

// Applies the parts of a pack the admin kept.
router.post("/personnalisation/pack/apply", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const { parts } = readPostedPack(req, res);
    const sections = (Array.isArray(req.body?.sections) ? req.body.sections : []).filter((s: any) => (PACK_SECTIONS as readonly string[]).includes(s));
    const update = packUpdate(parts, sections, res.locals.settings);
    if (Object.keys(update).length === 0) return res.status(400).json({ success: false, error: req.t("perso.pack_error_empty") });
    await db.settings.updateOne(eq("collection", idOf(res.locals.activeCollectionId)), { set: update }, { upsert: true });
    // What was just applied would otherwise hide behind an older draft in the preview.
    clearDraft(req);
    res.json({ success: true });
  } catch (err: any) {
    if (err instanceof PackError) return res.status(400).json({ success: false, error: req.t(err.message) });
    console.error("[ERR] pack apply", err);
    res.status(500).json({ success: false, error: req.t("errors.generic_server_error") });
  }
});

// Copies of the images items link to (#136, core/imageDownload.ts). The instance admin
// sets the default and may run over every collection; a collection admin sees and runs
// their own collection.
router.get("/instance/images", requireAuth, requireAdmin, async (_req: any, res: any) => {
  try {
    res.json({ success: true, ...(await instanceImageDownload()), status: imageDownloadStatus(), pending: await countExistingExternalImages() });
  } catch (err) {
    console.error("[ADMIN] Image download status error:", err);
    res.status(500).json({ success: false });
  }
});

router.post("/instance/images", requireAuth, requireAdmin, async (req: any, res: any) => {
  try {
    await setInstanceImageDownload(req.body.enabled === "on");
    res.redirect("/admin/instance?msg=saved#backup");
  } catch (err) {
    console.error("[ADMIN] Image download setting error:", err);
    res.redirect("/admin/instance?msg=generic_error#backup");
  }
});

router.post("/instance/images/run", requireAuth, requireAdmin, (_req: any, res: any) => {
  res.json({ success: true, started: startExistingImageDownload(), status: imageDownloadStatus() });
});

router.get("/images", requireAuth, requireCollectionRole("admin"), async (_req: any, res: any) => {
  try {
    res.json({ success: true, status: imageDownloadStatus(), pending: await countExistingExternalImages(res.locals.activeCollectionId) });
  } catch (err) {
    console.error("[ADMIN] Image download status error:", err);
    res.status(500).json({ success: false });
  }
});

router.post("/images/run", requireAuth, requireCollectionRole("admin"), (_req: any, res: any) => {
  res.json({ success: true, started: startExistingImageDownload(res.locals.activeCollectionId), status: imageDownloadStatus() });
});

router.post("/modules/save", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const moduleKeys = registry.getAll().map(p => p.collectionType);

    if (!moduleKeys.some(key => req.body[`${key}Active`] === "on")) {
      return res.redirect("/admin?msg=error_no_module");
    }

    const update: Record<string, any> = {};
    for (const key of moduleKeys) {
      update[`modules.${key}`] = req.body[`${key}Active`] === "on";
    }

    update.mergeDuplicates = req.body.mergeDuplicates === "on";
    // Anything not offered goes back to each member's own language.
    update.metadataLanguage = isMetadataLanguage(req.body.metadataLanguage) ? req.body.metadataLanguage : "";
    // Copies of linked images (core/imageDownload.ts): switching to "always" dates the
    // automatic pass, so only what changes from now on is taken without asking.
    if (COLLECTION_IMAGE_MODES.includes(req.body.imageDownload)) {
      update.imageDownload = req.body.imageDownload;
      if (req.body.imageDownload === "download" && res.locals.settings?.imageDownload !== "download") update.imageDownloadSince = new Date();
    }
    const articlesChanged = typeof req.body.sortArticles === "string"
      && parseSortArticles(req.body.sortArticles).join(",") !== articlesFromSetting(res.locals.settings?.sortArticles).join(",");
    if (articlesChanged) update.sortArticles = parseSortArticles(req.body.sortArticles);

    // Plugin-scoped settings (⚙ per module): pluginSetting_<pluginId>_<key>
    for (const p of registry.getAll()) {
      for (const opt of p.settings || []) {
        update[`pluginSettings.${p.id}.${opt.key}`] = req.body[`pluginSetting_${p.id}_${opt.key}`] === "on";
      }
    }

    // Order the collection prefers its sources in: sourceOrder_<pluginId>, a comma-separated
    // list of ids. Filtered against what the plugin declares, so a stale form or a hand-made
    // request cannot store an id that means nothing, and deduplicated, since a repeated id
    // would silently drop whichever source it displaced.
    for (const p of registry.getAll()) {
      const raw = req.body[`sourceOrder_${p.id}`];
      if (typeof raw !== "string") continue;
      const declared = new Set(pluginSources(p).map(s => s.id));
      const ids = [...new Set(raw.split(",").map((id: string) => id.trim()).filter((id: string) => declared.has(id)))];
      if (ids.length > 0) update[`sourceOrder.${p.id}`] = ids;
    }

    await db.settings.updateOne(eq("collection", idOf(res.locals.activeCollectionId)), { set: update }, { upsert: true });
    // Every title already stored is filed again with the new list.
    if (articlesChanged) await reconcileSortTitles(res.locals.activeCollectionId);

    res.redirect("/admin?msg=saved");
  } catch (err) {
    console.error("[ERR] modules save", err);
    res.status(500).send("[ERR] modules save failed.");
  }
});

router.post("/visibility/save", requireAuth, requireCollectionRole("admin"), async (req: any, res: any) => {
  try {
    const { applyToAdmin, hiddenItems, hiddenGenres, hiddenTypes } = req.body || {};

    let parsedItems = [];
    if (hiddenItems) {
      try {
        parsedItems = JSON.parse(hiddenItems);
      } catch (e) {
        parsedItems = [];
      }
    }

    const applyToAdminVal =
      applyToAdmin === "on" || applyToAdmin === "true" || applyToAdmin === true;
    const update = {
      "visibility.applyToAdmin": applyToAdminVal,
      "visibility.hiddenItems": parsedItems,
      "visibility.hiddenGenres": Array.isArray(hiddenGenres)
        ? hiddenGenres
        : hiddenGenres
          ? [hiddenGenres]
          : [],
      "visibility.hiddenTypes": Array.isArray(hiddenTypes)
        ? hiddenTypes
        : hiddenTypes
          ? [hiddenTypes]
          : [],
    };

    await db.settings.updateOne(eq("collection", idOf(res.locals.activeCollectionId)), { set: update }, { upsert: true });

    res.redirect("/admin?msg=saved");
  } catch (err) {
    console.error("[ERR] visibility save", err);
    res.status(500).send("[ERR] visibility save failed.");
  }
});

router.get(
  "/api/search-collection",
  requireAuth,
  requireCollectionRole("admin"),
  async (req: any, res: any) => {
    try {
      const { q } = req.query;
      const trimmedQ = typeof q === 'string' ? q.trim() : '';
      if (!trimmedQ) return res.json([]);

      // Every type's creator, and the title of whatever a type lists inside its items
      // (an album's tracks), so a hidden track can be found by its name too.
      const fields = new Set<string>(["title", "barcode"]);
      for (const plugin of registry.getAll()) {
        fields.add(plugin.creatorField);
        for (const [name, field] of Object.entries(plugin.storedFields || {})) {
          if (field.type === "records" && field.fields?.title) fields.add(`${name}.title`);
        }
      }

      const items = await db.items.find(and(
        eq("collection", idOf(res.locals.activeCollectionId)),
        or(...[...fields].map(field => contains(field, trimmedQ)), isId(trimmedQ) ? eq("_id", trimmedQ) : null)
      ), {
        limit: 10,
        fields: ["_id", "title", "artist", "author", "director", "kind", "cover_image", "format", "format_type", "platform", "media_type"]
      });

      res.json(items);
    } catch (err) {
      console.error("[ERR] search collection", err);
      res.status(500).json({ error: "Search failed" });
    }
  },
);

router.get(
  "/api/search-image-universal",
  requireAuth,
  requireCollectionRole("editor"),
  async (req: any, res: any) => {
    let { q, type } = req.query;
    q = typeof q === 'string' ? q.trim() : '';
    const pluginId = typeof req.query.plugin === 'string' ? req.query.plugin : '';

    try {
      // The picker names its plugin outright. `type` is what it used to send and is still
      // accepted: the route is a public endpoint of the instance, and an old page left
      // open in a tab must not start coming back empty.
      //
      // Nothing falls back to the legacy plugin any more. It used to, which is how a
      // custom plugin asking for its own images was handed music's album covers: a
      // plugin with no image source of its own now gets none rather than someone else's.
      const plugin = (pluginId ? registry.get(pluginId) : undefined)
        || registry.getAll().find(p => p.imageSearchType === type);

      if (!plugin) {
        return res.json([]);
      }

      // Every image source of the plugin at once, merged and deduplicated.
      const urls = await gatherImages(plugin, q, { language: metadataLanguage(req) }, res.locals.settings);
      console.log(`[SEARCH] ${plugin.id} found: ${urls.length} images`);
      res.json(urls);
    } catch (err: any) {
      console.error("[ERR] search image universal:", err.message);
      res.status(500).json({ error: "[ERR] connexion error" });
    }
  },
);

router.post(
  "/delete-last-items",
  requireAuth,
  requireCollectionRole("admin"),
  async (req: any, res: any) => {
    const { count, kind } = req.body;
    const n = parseInt(count);

    if (!n || n < 1) return res.status(400).json({ error: "Invalid count" });
    const allowedKinds = registry.getAll().map(p => p.kind);
    if (!allowedKinds.includes(kind))
      return res.status(400).json({ error: "Invalid kind" });

    try {
      // Counted the way the grid counts: "the last 3 items" means the last 3 lines someone
      // can see, and a show leaves with its seasons rather than counting as several.
      const items = await db.items.find(
        and(eq("collection", idOf(res.locals.activeCollectionId)), eq("kind", kind), missing("parent")),
        { sort: [desc("added_at"), desc("_id")], limit: n, fields: ["_id"] }
      );

      const deleted = await deleteItemsAndContents(items.map((i: any) => i._id));

      res.json({ deleted });
    } catch (err: any) {
      console.error("[ERR] delete-last-items:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

router.post(
  "/refresh-all/:pluginId",
  requireAuth,
  requireCollectionRole("admin"),
  async (req: any, res: any) => {
    const { pluginId } = req.params;
    const { mode = "all" } = req.body;
    const plugin = registry.get(pluginId);
    if (!plugin) return res.status(404).json({ error: "Plugin not found" });
    if (!canRefresh(plugin)) return res.status(400).json({ error: "Plugin does not support refresh" });

    try {
      const idField = plugin.externalIdField || '_id';

      // An item qualifies on either reference: the plugin's own id field, which is what
      // everything added before sources existed carries, or the stored source pair, which
      // is the only thing an item filled in from another database has. Selecting on the id
      // field alone is what would leave those out of every bulk run, silently.
      const query = and(
        eq("collection", idOf(res.locals.activeCollectionId)),
        // Something to refresh from: the plugin's own id, or a source pair
        or(and(exists(idField), ne(idField, null)), and(exists("source_id"), notIn("source_id", [null, ""]))),
        pluginKindFilter(plugin),
        mode === "missing"
          ? or(
            missing("genre"), eq("genre", ""), eq("genre", null),
            missing("genres"), emptyList("genres"),
            missing("styles"), emptyList("styles")
          )
          : null
      );

      const items = await db.items.find(query);
      if (items.length === 0) return res.json({ success: true, count: 0 });

      res.status(202).json({ success: true, total: items.length });

      (async () => {
        const io = req.app.get("io");
        let current = 0;
        let failed = 0;
        for (const item of items) {
          current++;
          let success = false;
          let retries = 0;
          while (!success && retries < 3) {
            try {
              if (io && retries === 0) {
                io.emit("refresh_all_progress", {
                  current,
                  total: items.length,
                  title: `${item[plugin.creatorField]} - ${item.title}`,
                });
              }

              const refreshedData = await refreshPatchFor(plugin, item, req);
              // "missing" mode only backfills genre metadata, never clobber cover/description/
              // publisher/etc that the user may have edited by hand.
              let dataToApply = refreshedData;
              if (mode === "missing") {
                dataToApply = {};
                for (const k of ["genre", "genres", "styles"]) {
                  if (refreshedData[k] !== undefined) dataToApply[k] = refreshedData[k];
                }
              }
              // Same realignment as the single-item refresh: a new cover replaces the old
              // one inside the gallery instead of pushing it down into it. Copied rather
              // than mutated, since in the full mode this is the plugin's own return value.
              const update = { ...dataToApply };
              const replacedCover = alignImagesAfterRefresh(item, update);
              // Written even when the provider changed nothing, so the date says when the
              // item was last checked rather than when it last happened to differ.
              //
              // Through the discriminator model rather than the base one: the plugin's own
              // paths (developer, publisher, tracklist...) do not exist on the base schema,
              // and strict mode drops them without a word. A bulk run reported every item
              // as refreshed while writing back only the fields the base schema shares.
              // The single-item route sidesteps this by casting through `kind` in its filter.
              await db.items.updateOne(eq("_id", idOf(item._id)), { set: { ...update, ...syncStamp() } }, { kind: plugin.kind });
              copyItemImagesSoon(item._id, item.collection);
              if (replacedCover) {
                try {
                  await deleteUnusedManagedItemImages([replacedCover]);
                } catch (cleanupError) {
                  console.warn('[ITEM IMAGE] Post-refresh cleanup failed:', cleanupError);
                }
              }

              success = true;
              await new Promise((r) => setTimeout(r, plugin.bulkRefreshDelayMs ?? 500));
            } catch (err: any) {
              retries++;
              console.error(
                `[ERR] Refresh bulk ID for ${plugin.id} (Attempt ${retries}):`,
                err.message,
              );
              // Nothing about this item can change between attempts: retrying only
              // stretches the run by 6 seconds per item for the same failure.
              if (err instanceof PermanentRefreshError) break;
              const waitMs = Number.isFinite(err?.retryAfterMs) && err.retryAfterMs > 0 ? err.retryAfterMs : 2000;
              await new Promise((r) => setTimeout(r, waitMs));
            }
          }
          if (!success) failed++;
        }
        const summary = bulkRefreshSummary(current, failed);
        console.log(`[Bulk refresh] ${plugin.id}: ${summary.updated}/${summary.count} refreshed, ${summary.failed} failed.`);
        if (io) io.emit("refresh_all_finished", summary);
      })();

    } catch (err: any) {
      console.error("[ERR] Bulk refresh route:", err.message);
      if (!res.headersSent) res.status(500).json({ error: err.message });
    }
  }
);

export = router;
