import { describe, expect, it } from "vitest";
import { walletOptions } from "../lib/wallets";

const generic = { uid: "g", id: "injected", name: "Injected", type: "injected" };
const rainbow = { uid: "r", id: "me.rainbow", name: "Rainbow", icon: "data:image/svg+xml,r", type: "injected" };
const metamask = { uid: "m", id: "io.metamask", name: "MetaMask", icon: "data:image/svg+xml,m", type: "injected" };
const rabby = { uid: "b", id: "io.rabby", name: "Rabby Wallet", icon: "data:image/svg+xml,b", type: "injected" };

describe("walletOptions", () => {
  it("lists discovered wallets with MetaMask first and drops the generic window.ethereum connector", () => {
    const opts = walletOptions([generic, rainbow, rabby, metamask]);
    expect(opts.map((o) => o.name)).toEqual(["MetaMask", "Rabby Wallet", "Rainbow"]);
    expect(opts.some((o) => o.uid === "g")).toBe(false);
  });

  it("falls back to the generic browser wallet when no wallet announced itself", () => {
    const opts = walletOptions([generic]);
    expect(opts).toEqual([{ uid: "g", name: "Browser wallet", icon: undefined, metamask: false }]);
  });

  it("dedupes the same wallet announced twice", () => {
    const opts = walletOptions([metamask, { ...metamask, uid: "m2" }]);
    expect(opts.map((o) => o.uid)).toEqual(["m"]);
  });

  it("only keeps data: or https: icons", () => {
    const opts = walletOptions([{ ...rabby, icon: "javascript:alert(1)" }, metamask]);
    expect(opts.find((o) => o.name === "Rabby Wallet")?.icon).toBeUndefined();
    expect(opts.find((o) => o.name === "MetaMask")?.icon).toBe("data:image/svg+xml,m");
  });

  it("returns nothing when there are no connectors", () => {
    expect(walletOptions([])).toEqual([]);
  });
});
