import { useEffect, useMemo, useState } from "react";
import { Reorder, useDragControls } from "framer-motion";
import { AddLine, ArrowUpLine, PauseCircleLine, Refresh1Line, Delete2Line, Edit2Line, CodeLine } from "@mingcute/react";
import Button from "@/shared/ui/Button";
import TextInput from "@/shared/ui/TextInput";
import ToggleSwitch from "@/shared/ui/ToggleSwitch";
import GrabberIcon from "@/shared/ui/GrabberIcon";
import { useToast } from "@/shared/ui";
import { useTranslation } from "@/languages";
import {
  addonErrorMessage,
  addonSourceFromManifest,
  probeAddon,
  type AddonProbeResult,
} from "../lib/addonClient";
import { addonSettingValue } from "../lib/settings";
import { isTidalBase } from "../lib/tidal";
import { newAddonId, useAddonStore } from "../store/addonStore";
import {
  isPluginAuthoringAvailable,
  localPluginIdFromUrl,
  pluginBaseUrl,
  repairLocalPluginSources,
  type UserPluginDef,
} from "../lib/userPlugins";
import PluginEditor from "./PluginEditor";
import type { AddonSettingDefinition, AddonSource } from "../types";

function Spinner() {
  return (
    <span className="h-[13px] w-[13px] shrink-0 animate-spin rounded-full border-2 border-text-secondary border-t-transparent" />
  );
}

function AddonSettingControl({
  source,
  definition,
}: {
  source: AddonSource;
  definition: AddonSettingDefinition;
}) {
  const setSetting = useAddonStore((state) => state.setSetting);
  const value = addonSettingValue(source, definition);

  if (definition.type === "select" && definition.options?.length) {
    return (
      <label className="flex min-w-0 items-center gap-[8px]">
        <span className="text-[11.5px] text-text-secondary">{definition.label}</span>
        <select
          value={value}
          onChange={(event) => setSetting(source.id, definition.key, event.target.value)}
          className="h-[30px] max-w-[230px] rounded-lg border border-border-primary bg-bg-elevated px-[8px] text-[12px] text-text-primary outline-none transition-colors hover:border-border-secondary focus:border-accent-primary/70"
          style={{ fontFamily: "var(--font-inter), sans-serif" }}
        >
          {definition.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (definition.type === "boolean" || definition.type === "toggle") {
    return (
      <label className="flex items-center gap-[8px]">
        <span className="text-[11.5px] text-text-secondary">{definition.label}</span>
        <ToggleSwitch
          checked={value === "true"}
          onChange={(checked) =>
            setSetting(source.id, definition.key, checked ? "true" : "false")
          }
          ariaLabel={definition.label}
        />
      </label>
    );
  }

  return (
    <label className="flex min-w-0 items-center gap-[8px]">
      <span className="text-[11.5px] text-text-secondary">{definition.label}</span>
      <TextInput
        size="sm"
        value={value}
        onChange={(event) => setSetting(source.id, definition.key, event.target.value)}
        className="max-w-[230px]"
        aria-label={definition.label}
      />
    </label>
  );
}

function AddonRow({
  source,
  onEditPlugin,
}: {
  source: AddonSource;
  onEditPlugin?: (source: AddonSource) => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const setEnabled = useAddonStore((state) => state.setEnabled);
  const removeSource = useAddonStore((state) => state.removeSource);
  const updateSource = useAddonStore((state) => state.updateSource);
  const recordCheck = useAddonStore((state) => state.recordCheck);
  const controls = useDragControls();

  const [editing, setEditing] = useState(false);
  const [draftUrl, setDraftUrl] = useState(source.url);
  const [draftName, setDraftName] = useState(source.name);
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!editing) {
      setDraftUrl(source.url);
      setDraftName(source.name);
    }
  }, [editing, source.name, source.url]);

  const handleTest = async () => {
    setBusy("test");
    setError(null);
    try {
      const { baseUrl, manifest } = await probeAddon(source.url);
      recordCheck(source.id, {
        url: baseUrl,
        name: manifest.name,
        version: manifest.version,
        settingDefs: manifest.settings,
        status: "ok",
      });
      toast(t("settings.addons.test_ok") || "Source is reachable", "checkmark", {
        description: `${manifest.name} v${manifest.version} · Ok`,
      });
    } catch (err) {
      const reason = addonErrorMessage(err);
      recordCheck(source.id, {
        url: source.url,
        name: source.name,
        version: source.version,
        status: "error",
        error: reason,
      });
      setError(reason);
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async () => {
    const nextUrl = draftUrl.trim();
    const nextName = draftName.trim();
    if (!nextUrl) {
      setError(t("settings.addons.url_required") || "Enter an addon URL.");
      return;
    }

    setBusy("save");
    setError(null);
    try {
      if (nextUrl !== source.url) {
        const { baseUrl, manifest } = await probeAddon(nextUrl);
        recordCheck(source.id, {
          url: baseUrl,
          name: nextName || manifest.name,
          version: manifest.version,
          settingDefs: manifest.settings,
          status: "ok",
        });
      } else {
        updateSource(source.id, { name: nextName || source.name });
      }
      setEditing(false);
    } catch (err) {
      setError(addonErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = () => {
    removeSource(source.id);
    toast(t("settings.addons.removed") || "Addon removed", "info", {
      description: source.name,
    });
  };

  const statusText =
    source.lastStatus === "ok"
      ? `${source.name} v${source.version} · Ok`
      : source.lastStatus === "error"
        ? `${source.name} v${source.version} · ${source.lastError ?? "Error"}`
        : null;

  return (
    <Reorder.Item
      value={source}
      id={source.id}
      dragListener={false}
      dragControls={controls}
      className="group relative rounded-xl border border-border-primary bg-bg-elevated p-[12px]"
      whileDrag={{ scale: 1.008, boxShadow: "0 14px 36px -18px rgba(0,0,0,0.65)" }}
      transition={{ duration: 0.14 }}
    >
      <div className="flex items-start gap-[10px]">
        <button
          type="button"
          aria-label={t("settings.addons.reorder") || "Reorder addon"}
          onPointerDown={(event) => {
            controls.start(event);
          }}
          className="mt-[2px] flex h-[24px] w-[18px] shrink-0 cursor-grab items-center justify-center border-0 bg-transparent p-0 text-text-tertiary transition-colors hover:text-text-primary active:cursor-grabbing"
        >
          <GrabberIcon />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-[7px]">
            <span className="max-w-[280px] truncate text-[13px] font-[550] text-text-primary">
              {source.name}
            </span>
            <span className="rounded-full bg-bg-hover px-[6px] py-[1px] text-[10px] font-[600] text-text-tertiary">
              v{source.version}
            </span>
            <span
              className={`rounded-full px-[6px] py-[1px] text-[9.5px] font-[700] uppercase tracking-[0.05em] ${
                source.lastStatus === "ok"
                  ? "bg-emerald-500/15 text-emerald-400"
                  : source.lastStatus === "error"
                    ? "bg-accent-soft text-accent-primary"
                    : "bg-bg-hover text-text-tertiary"
              }`}
            >
              {source.lastStatus === "ok"
                ? t("settings.addons.status_ok") || "Ok"
                : source.lastStatus === "error"
                  ? t("settings.addons.status_error") || "Error"
                  : t("settings.addons.status_unchecked") || "Unchecked"}
            </span>
            {!source.enabled ? (
              <span className="inline-flex items-center gap-[4px] rounded-full bg-bg-hover px-[6px] py-[1px] text-[9.5px] font-[650] uppercase tracking-[0.05em] text-text-tertiary">
                <PauseCircleLine size={10} />
                {t("common.off") || "Off"}
              </span>
            ) : null}
          </div>

          <p className="m-0 mt-[3px] max-w-full truncate text-[11.5px] leading-snug text-text-tertiary">
            {source.url}
          </p>

          {isTidalBase(source.url) ? (
            <p className="m-0 mt-[4px] text-[11.5px] leading-snug text-amber-400/90">
              {t("settings.addons.tidal_preview") ||
                "30-second previews. Full playback needs a TIDAL session."}
            </p>
          ) : null}

          {statusText ? (
            <p className="m-0 mt-[4px] text-[11.5px] leading-snug text-text-secondary">
              {statusText}
            </p>
          ) : null}
          {error ? (
            <p className="m-0 mt-[4px] text-[11.5px] leading-snug text-accent-primary">{error}</p>
          ) : null}

          {source.settingDefs && source.settingDefs.length > 0 ? (
            <div className="mt-[9px] flex flex-wrap gap-x-[14px] gap-y-[8px]">
              {source.settingDefs.map((definition) => (
                <AddonSettingControl
                  key={definition.key}
                  source={source}
                  definition={definition}
                />
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-[6px]">
          <ToggleSwitch
            checked={source.enabled}
            onChange={(enabled) => setEnabled(source.id, enabled)}
            ariaLabel={`${source.name} ${t("common.on") || "enabled"}`}
          />
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={handleTest}
            disabled={busy !== null}
            title={t("settings.addons.test") || "Test"}
          >
            {busy === "test" ? <Spinner /> : <Refresh1Line size={13} />}
            {t("settings.addons.test") || "Test"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setEditing((open) => !open);
              setError(null);
                      }}
            aria-label={t("settings.addons.edit") || "Edit addon"}
          >
            <Edit2Line size={13} />
          </Button>
          {onEditPlugin ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onEditPlugin(source)}
              aria-label={t("settings.plugins.edit_title") || "Edit plugin"}
              title={t("settings.plugins.edit_title") || "Edit plugin"}
            >
              <CodeLine size={13} />
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleDelete}
            aria-label={t("settings.addons.delete") || "Delete addon"}
          >
            <Delete2Line size={13} />
          </Button>
        </div>
      </div>

      {editing ? (
        <div className="mt-[10px] flex flex-col gap-[8px] border-t border-solid border-border-primary pt-[10px] md:flex-row md:items-center">
          <TextInput
            size="sm"
            value={draftUrl}
            onChange={(event) => setDraftUrl(event.target.value)}
            placeholder="https://host/a/lossless"
            aria-label={t("settings.addons.url") || "Addon URL"}
            className="min-w-0 flex-1"
          />
          <TextInput
            size="sm"
            value={draftName}
            onChange={(event) => setDraftName(event.target.value)}
            placeholder={t("settings.addons.name_placeholder") || "Display name"}
            aria-label={t("settings.addons.name") || "Display name"}
            className="md:w-[190px]"
          />
          <div className="flex gap-[6px]">
            <Button
              type="button"
              size="sm"
              variant="primary"
              onClick={handleSave}
              disabled={busy !== null}
            >
              {busy === "save" ? <Spinner /> : null}
              {t("common.save") || "Save"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setEditing(false);
                setDraftUrl(source.url);
                setDraftName(source.name);
                setError(null);
              }}
            >
              {t("common.cancel") || "Cancel"}
            </Button>
          </div>
        </div>
      ) : null}
    </Reorder.Item>
  );
}

function AddSourceForm({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const addSource = useAddonStore((state) => state.addSource);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<"test" | "add" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [probe, setProbe] = useState<AddonProbeResult | null>(null);

  const runProbe = async (): Promise<AddonProbeResult | null> => {
    if (!url.trim()) {
      setError(t("settings.addons.url_required") || "Enter an addon URL.");
      return null;
    }
    setError(null);
    try {
      const result = await probeAddon(url);
      setProbe(result);
      return result;
    } catch (err) {
      setProbe(null);
      setError(addonErrorMessage(err));
      return null;
    }
  };

  const handleTest = async () => {
    setBusy("test");
    try {
      await runProbe();
    } finally {
      setBusy(null);
    }
  };

  const handleAdd = async () => {
    setBusy("add");
    try {
      const result = probe ?? (await runProbe());
      if (!result) return;
      addSource(addonSourceFromManifest(result.baseUrl, result.manifest, newAddonId()));
      toast(t("settings.addons.added") || "Addon added", "checkmark", {
        description: `${result.manifest.name} v${result.manifest.version} · Ok`,
      });
      onClose();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-[9px] rounded-xl border border-border-primary bg-bg-elevated p-[12px]">
      <div className="flex flex-col gap-[2px]">
        <span className="text-[13px] font-[550] text-text-primary">
          {t("settings.addons.add_title") || "Add an addon source"}
        </span>
        <span className="text-[12px] leading-snug text-text-tertiary">
          {t("settings.addons.add_desc") ||
            "Paste the addon base URL. Neritium probes /manifest.json and stores the exact base that answers."}
        </span>
      </div>
      <div className="flex flex-col gap-[8px] sm:flex-row">
        <TextInput
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            setProbe(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") void handleTest();
          }}
          placeholder="https://bitchord-addon-gateway.shotbyadii.workers.dev/a/lossless"
          aria-label={t("settings.addons.url") || "Addon URL"}
          icon={<AddLine size={16} />}
          autoFocus
          className="min-w-0 flex-1"
        />
        <div className="flex gap-[6px]">
          <Button
            type="button"
            variant="secondary"
            onClick={() => void handleTest()}
            disabled={busy !== null}
          >
            {busy === "test" ? <Spinner /> : null}
            {t("settings.addons.test") || "Test"}
          </Button>
          <Button type="button" onClick={() => void handleAdd()} disabled={busy !== null}>
            {busy === "add" ? <Spinner /> : null}
            {t("settings.addons.add_source") || "Add Source"}
          </Button>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy !== null}>
            {t("common.cancel") || "Cancel"}
          </Button>
        </div>
      </div>
      {error ? (
        <p className="m-0 text-[12px] leading-snug text-accent-primary">{error}</p>
      ) : null}
      {!error && probe ? (
        <p className="m-0 text-[12px] leading-snug text-emerald-400">
          {probe.manifest.name} v{probe.manifest.version} · Ok
        </p>
      ) : null}
    </div>
  );
}

/**
 * Settings → Addons. Lists stored addon sources, validates them against their
 * manifest, renders the manifest's own setting controls and lets the user
 * reorder search priority by dragging.
 */
export function AddonsTab(_props: { searchQuery?: string }) {
  const { t } = useTranslation();
  const sources = useAddonStore((state) => state.sources);
  const setOrder = useAddonStore((state) => state.setOrder);
  const [adding, setAdding] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPlugin, setEditingPlugin] = useState<UserPluginDef | null>(null);
  const [authoringAvailable, setAuthoringAvailable] = useState(false);
  const [pluginBase, setPluginBase] = useState<string | null>(null);

  const ordered = useMemo(
    () => [...sources].sort((a, b) => b.priority - a.priority),
    [sources],
  );

  // Rebase sources still pointing at an old plugin-host port (the host falls
  // back upward when its preferred port is busy) and reveal the editor button
  // once the bridge confirms plugin support.
  useEffect(() => {
    if (!isPluginAuthoringAvailable()) return;
    setAuthoringAvailable(true);
    void pluginBaseUrl().then((base) => {
      if (base) setPluginBase(base);
    });
    void repairLocalPluginSources();
  }, []);

  const openEditor = (plugin: UserPluginDef | null) => {
    setEditingPlugin(plugin);
    setEditorOpen(true);
  };

  const editPluginFromSource = async (source: AddonSource) => {
    const base = await pluginBaseUrl();
    const id = localPluginIdFromUrl(source.url, base);
    if (!id) return;
    const plugin = await window.neritiumElectron?.userPluginsGet?.(id);
    if (plugin) openEditor(plugin);
  };

  return (
    <div className="flex flex-col gap-[14px]">
      <div className="flex flex-col gap-[2px]">
        <span className="text-text-primary text-[13px] font-[500] leading-snug tracking-[-0.006em]">
          {t("settings.addons.title") || "Addon sources"}
        </span>
        <span className="text-text-tertiary text-[12.5px] leading-relaxed">
          {t("settings.addons.description") ||
            "Paste an HTTP JSON addon URL. Enabled sources are queried alongside native providers; results are tagged and fall back to native playback if the addon cannot serve them."}
        </span>
      </div>

      {ordered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border-primary px-[12px] py-[16px] text-center">
          <p className="m-0 text-[12.5px] font-[500] text-text-secondary">
            {t("settings.addons.empty_title") || "No addon sources yet"}
          </p>
          <p className="m-0 mt-[3px] text-[11.5px] text-text-tertiary">
            {t("settings.addons.empty_desc") ||
              "Add a BitChord-compatible gateway to search lossless catalogs."}
          </p>
        </div>
      ) : (
        <Reorder.Group
          axis="y"
          values={ordered}
          onReorder={(next) => setOrder(next.map((item) => item.id))}
          className="flex list-none flex-col gap-[8px] p-0"
        >
          {ordered.map((source) => (
            <AddonRow
              key={source.id}
              source={source}
              onEditPlugin={
                pluginBase && localPluginIdFromUrl(source.url, pluginBase)
                  ? editPluginFromSource
                  : undefined
              }
            />
          ))}
        </Reorder.Group>
      )}

      {editorOpen ? (
        <PluginEditor
          initial={editingPlugin}
          onClose={() => {
            setEditorOpen(false);
            setEditingPlugin(null);
          }}
        />
      ) : adding ? (
        <AddSourceForm onClose={() => setAdding(false)} />
      ) : (
        <div className="flex items-center gap-[8px]">
          <Button type="button" variant="secondary" size="sm" onClick={() => setAdding(true)}>
            <AddLine size={14} />
            {t("settings.addons.add_source") || "Add Source"}
          </Button>
          {authoringAvailable ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => openEditor(null)}
              title={t("settings.plugins.create_title") || "Create a plugin"}
            >
              <CodeLine size={14} />
              {t("settings.plugins.create_button") || "Create plugin"}
            </Button>
          ) : null}
          {ordered.length > 0 ? (
            <span className="flex items-center gap-[5px] text-[11px] text-text-tertiary">
              <ArrowUpLine size={12} />
              {t("settings.addons.priority_hint") ||
                "Drag to change which source is queried first."}
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}

export default AddonsTab;
