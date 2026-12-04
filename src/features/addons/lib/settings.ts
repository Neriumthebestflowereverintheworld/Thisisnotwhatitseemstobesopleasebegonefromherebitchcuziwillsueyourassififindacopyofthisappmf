import type { AddonSettingDefinition, AddonSource } from "../types";

/** Selected value for a manifest setting, clamped to a still-valid option. */
export function addonSettingValue(
  source: AddonSource,
  definition: AddonSettingDefinition,
): string {
  const stored = source.settings[definition.key];
  if (typeof stored === "string") {
    const valid =
      !definition.options?.length ||
      definition.options.some((option) => option.value === stored);
    if (valid) return stored;
  }
  if (typeof definition.default === "string") return definition.default;
  return definition.options?.[0]?.value ?? "";
}

/**
 * The setting that controls an addon's stream quality. Addons in the wild use
 * `quality`, but a select whose key mentions quality is accepted too.
 */
export function addonQualitySetting(
  source: AddonSource,
): AddonSettingDefinition | null {
  const definitions = source.settingDefs ?? [];
  return (
    definitions.find((definition) => definition.key === "quality") ??
    definitions.find(
      (definition) =>
        definition.type === "select" &&
        /quality|bitrate|tier/i.test(definition.key),
    ) ??
    null
  );
}
