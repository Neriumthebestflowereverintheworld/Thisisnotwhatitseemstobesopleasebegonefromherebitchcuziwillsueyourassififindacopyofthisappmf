import { useEffect, useState } from "react";
import Button from "@/shared/ui/Button";
import TextInput from "@/shared/ui/TextInput";
import { useToast } from "@/shared/ui";
import { useTranslation } from "@/languages";
import { addonSourceFromManifest, probeAddon } from "../lib/addonClient";
import { newAddonId, useAddonStore } from "../store/addonStore";
import {
  PLUGIN_TEMPLATE,
  pluginBaseUrl,
  type UserPluginDef,
} from "../lib/userPlugins";

/**
 * In-app plugin authoring (desktop).
 *
 * The user writes a script that exports search() and stream(); the main
 * process hosts it as a local addon endpoint, and saving registers the source
 * in the normal addon list. "Test" runs the endpoint round-trip for real, so
 * what the user validates is what plays.
 */

export interface PluginDraft {
  /** Empty for a new plugin; an existing id replaces it. */
  id: string;
  name: string;
  version: string;
  description?: string;
  script: string;
}

export type PluginDef = PluginDraft & { updatedAt: number };

function Spinner() {
  return (
    <span className="h-[13px] w-[13px] shrink-0 animate-spin rounded-full border-2 border-text-secondary border-t-transparent" />
  );
}

interface PluginEditorProps {
  initial: PluginDraft | null;
  onClose: () => void;
}

export default function PluginEditor({ initial, onClose }: PluginEditorProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const addSource = useAddonStore((state) => state.addSource);
  const initialDef = initial as PluginDef | null;

  const [name, setName] = useState(initial?.name ?? "");
  const [version, setVersion] = useState(initial?.version ?? "1.0.0");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [script, setScript] = useState(initial?.script || PLUGIN_TEMPLATE);
  const [testQuery, setTestQuery] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | null>(null);

  useEffect(() => {
    return () => setTestResult(null);
  }, []);

  const handleTest = async () => {
    setBusy("test");
    setError(null);
    setTestResult(null);
    try {
      const base = await pluginBaseUrl();
      if (!base) throw new Error(t("settings.plugins.unavailable") || "The plugin host is not running.");
      const def = await window.neritiumElectron!.userPluginsSave!({
        id: initialDef?.id || "draft-test",
        name: name.trim() || "Draft plugin",
        version: version.trim() || "1.0.0",
        description: description.trim(),
        script,
      });
      const url = `${base}/${def.id}`;
      const manifest = await probeAddon(url);
      if (!testQuery.trim()) {
        setTestResult(
          t("settings.plugins.test_manifest_ok") ||
            `Manifest ok — ${manifest.manifest.name} v${manifest.manifest.version}. Type a query to test search.`,
        );
        return;
      }
      const search = await fetch(`${url}/search?q=${encodeURIComponent(testQuery.trim())}`);
      const body = (await search.json()) as { tracks?: unknown[] };
      const count = Array.isArray(body.tracks) ? body.tracks.length : 0;
      setTestResult(
        t("settings.plugins.test_ok") ||
          `Search ok — ${count} track${count === 1 ? "" : "s"} for "${testQuery.trim()}".`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async () => {
    const pluginName = name.trim();
    if (!pluginName) {
      setError(t("settings.plugins.name_required") || "Give the plugin a name.");
      return;
    }
    setBusy("save");
    setError(null);
    try {
      let def: UserPluginDef;
      if (initialDef?.id) {
        def = await window.neritiumElectron!.userPluginsSave!({
          id: initialDef.id,
          name: pluginName,
          version: version.trim() || "1.0.0",
          description: description.trim(),
          script,
        });
      } else {
        // Colliding slugs are the user's reminder to rename — surfaced as-is.
        const id = pluginName
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 63) || "plugin";
        def = await window.neritiumElectron!.userPluginsSave!({
          id,
          name: pluginName,
          version: version.trim() || "1.0.0",
          description: description.trim(),
          script,
        });
      }
      const base = await pluginBaseUrl();
      const url = `${base}/${def.id}`;
      const { manifest } = await probeAddon(url);
      const existing = useAddonStore
        .getState()
        .sources.find((source) => source.url === url);
      if (existing) {
        useAddonStore.getState().updateSource(existing.id, {
          name: manifest.name,
          version: manifest.version,
          settingDefs: manifest.settings,
          lastStatus: "ok",
          lastError: null,
          lastCheckedAt: Date.now(),
        });
      } else {
        addSource(addonSourceFromManifest(url, manifest, newAddonId()));
      }
      toast(t("settings.plugins.saved") || "Plugin saved", "checkmark", {
        description: `${def.name} · ${url}`,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-[10px] rounded-xl border border-border-primary bg-bg-elevated p-[12px]">
      <div className="flex flex-col gap-[2px]">
        <span className="text-[13px] font-[550] text-text-primary">
          {initial?.id
            ? t("settings.plugins.edit_title") || "Edit plugin"
            : t("settings.plugins.create_title") || "Create a plugin"}
        </span>
        <span className="text-[12px] leading-snug text-text-tertiary">
          {t("settings.plugins.create_desc") ||
            "Write a search()/stream() script. Neritium hosts it locally and it behaves like any installed addon."}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-[8px] sm:grid-cols-3">
        <TextInput
          size="sm"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t("settings.plugins.name_placeholder") || "Plugin name"}
          aria-label={t("settings.plugins.name_label") || "Plugin name"}
        />
        <TextInput
          size="sm"
          value={version}
          onChange={(event) => setVersion(event.target.value)}
          placeholder="1.0.0"
          aria-label={t("settings.plugins.version_label") || "Version"}
        />
        <TextInput
          size="sm"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={t("settings.plugins.description_placeholder") || "Short description (optional)"}
          aria-label={t("settings.plugins.description_label") || "Description"}
        />
      </div>

      <textarea
        value={script}
        onChange={(event) => setScript(event.target.value)}
        spellCheck={false}
        aria-label={t("settings.plugins.script_label") || "Plugin script"}
        className="h-[260px] w-full resize-y rounded-lg border border-border-primary bg-bg-primary p-[10px] font-mono text-[11.5px] leading-[1.55] text-text-primary outline-none transition-colors hover:border-border-secondary focus:border-accent-primary/70"
      />

      <div className="flex flex-col gap-[8px] sm:flex-row sm:items-center">
        <TextInput
          size="sm"
          value={testQuery}
          onChange={(event) => setTestQuery(event.target.value)}
          placeholder={t("settings.plugins.test_query_placeholder") || "Query for the test search"}
          aria-label={t("settings.plugins.test_query_label") || "Test search query"}
          className="sm:max-w-[260px]"
        />
        <Button type="button" size="sm" variant="secondary" onClick={handleTest} disabled={busy !== null}>
          {busy === "test" ? <Spinner /> : null}
          {t("settings.plugins.test") || "Test"}
        </Button>
        <div className="flex gap-[6px] sm:ml-auto">
          <Button type="button" size="sm" variant="primary" onClick={handleSave} disabled={busy !== null}>
            {busy === "save" ? <Spinner /> : null}
            {t("common.save") || "Save"}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            {t("common.cancel") || "Cancel"}
          </Button>
        </div>
      </div>

      {testResult ? (
        <p className="m-0 text-[11.5px] leading-snug text-emerald-400">{testResult}</p>
      ) : null}
      {error ? <p className="m-0 text-[11.5px] leading-snug text-accent-primary">{error}</p> : null}
    </div>
  );
}
