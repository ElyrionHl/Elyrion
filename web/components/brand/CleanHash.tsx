"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { hashTarget, withoutHash } from "@/lib/clean-url";

/**
 * Keeps the address bar free of #fragments. Section links (e.g. /docs#prescore) still scroll
 * to their section; once there, the fragment is removed with history.replaceState, so the
 * URL reads /docs. Renders nothing; place once in the site layout.
 */
export function CleanHash() {
  const pathname = usePathname();

  useEffect(() => {
    const strip = (scroll: boolean) => {
      const { pathname: path, search, hash } = window.location;
      const clean = withoutHash(path, search, hash);
      if (clean === null) return;
      if (scroll) {
        const id = hashTarget(hash);
        const el = id ? document.getElementById(id) : null;
        el?.scrollIntoView({ block: "start" });
      }
      window.history.replaceState(window.history.state, "", clean);
    };

    // Arriving from another page with a fragment: let the page render, land on the section, then clean up.
    const t = window.setTimeout(() => strip(true), 120);
    // In-page section links: the scroll already happened, only clean the address.
    const onHash = () => strip(false);
    window.addEventListener("hashchange", onHash);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("hashchange", onHash);
    };
  }, [pathname]);

  return null;
}

export default CleanHash;
