import { describe, expect, it } from "vitest";
import { handleSharePage } from "./share";
import { HttpError } from "./http";

const env = {};
const request = () => new Request("https://api.neritium.xyz/track?id=x");
const url = (target: string) => new URL(target);

describe("handleSharePage", () => {
  it("serves an html card with the deeplink and download fallback", async () => {
    const response = await handleSharePage(
      request(),
      env,
      "track",
      url("https://api.neritium.xyz/track?id=dQw4w9WgXcQ"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("Track on Neritium");
    expect(html).toContain("neritium://track?id=dQw4w9WgXcQ");
    expect(html).toContain("https://neritium.xyz");
  });

  it("escapes hostile ids before embedding them in the page", async () => {
    const response = await handleSharePage(
      request(),
      env,
      "track",
      url('https://api.neritium.xyz/track?id="><script>alert(1)</script>'),
    );
    const html = await response.text();
    // the id only ever appears url-encoded inside the deeplink, never raw
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("id=%22%3E");
  });

  it("rejects unknown link types", async () => {
    await expect(
      handleSharePage(request(), env, "user", url("https://api.neritium.xyz/user?id=1")),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects links without an id", async () => {
    await expect(
      handleSharePage(request(), env, "track", url("https://api.neritium.xyz/track")),
    ).rejects.toBeInstanceOf(HttpError);
  });
});
