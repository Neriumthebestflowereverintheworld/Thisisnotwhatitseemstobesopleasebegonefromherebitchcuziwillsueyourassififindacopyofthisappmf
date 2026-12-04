import { useEffect, useState } from "react";
import { EmojiProvider } from "react-apple-emojis";
import type { EmojiData } from "react-apple-emojis";

/**
 * Emoji rendering needs ~400 KB of name→image mappings, but emojis are rare
 * (a track title here and there). The data therefore loads in its own chunk
 * after startup instead of riding the initial bundle; until it arrives the
 * provider renders children as-is and emojis fall back to plain text.
 */
export function AppleEmojiProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [data, setData] = useState<EmojiData | null>(null);

  useEffect(() => {
    let cancelled = false;
    void import("react-apple-emojis/src/data.json")
      .then((module) => {
        if (!cancelled) setData(module.default as EmojiData);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!data) return <>{children}</>;
  return <EmojiProvider data={data}>{children}</EmojiProvider>;
}

export default AppleEmojiProvider;
