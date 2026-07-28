"use client";

import { useEffect, useRef } from "react";

import {
  parseDiscordImplicitFragment,
  safeCompletionTarget,
  type DiscordImplicitCompletion,
} from "@/lib/discordImplicit";

export function DiscordCallbackScreen() {
  const completionRef = useRef<
    DiscordImplicitCompletion | null | undefined
  >(undefined);

  useEffect(() => {
    if (completionRef.current === undefined) {
      const fragment = window.location.hash;
      window.history.replaceState(
        null,
        "",
        "/auth/discord/callback",
      );
      completionRef.current =
        parseDiscordImplicitFragment(fragment);
    }

    const completion = completionRef.current;
    if (!completion) {
      window.location.replace("/login?error=failed");
      return;
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    void (async () => {
      try {
        const response = await fetch("/auth/discord/complete", {
          body: JSON.stringify(completion),
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          method: "POST",
          redirect: "follow",
          signal: controller.signal,
        });
        const target = safeCompletionTarget(
          response.url,
          window.location.origin,
        );
        window.location.replace(
          target ?? "/login?error=failed",
        );
      } catch {
        window.location.replace("/login?error=failed");
      } finally {
        window.clearTimeout(timeout);
      }
    })();

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  return (
    <main className="login-shell">
      <section
        className="callback-card"
        aria-labelledby="callback-title"
        aria-live="polite"
      >
        <img
          alt=""
          aria-hidden="true"
          className="callback-icon"
          height="96"
          src="/chartscope-app-icon.png"
          width="96"
        />
        <h1 id="callback-title">Discordログインを確認しています</h1>
        <span className="callback-spinner" aria-hidden="true" />
      </section>
    </main>
  );
}
