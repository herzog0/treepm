import { render } from "@testing-library/react";
import type { SpatialNodeContent } from "@treepm/react";
import { afterEach, describe, expect, it } from "vitest";
import { makeTicket } from "../test/fakes.js";
import { setTestLanguage } from "../test/i18n.js";
import type { MapNode } from "./items.js";
import { renderNodeContent } from "./nodeContent.js";
import { SITUATION_COLORS } from "./situation.js";

afterEach(async () => {
  await setTestLanguage("pt-BR");
});

const leaf = makeTicket("t1", "alfa", 3, "Tela de cadastro", { status: "todo", place: "early" });
const node = (earlyStart: MapNode["earlyStart"]): MapNode => ({
  id: leaf.id, parentId: "alfa", kind: "ticket", label: leaf.title, color: SITUATION_COLORS.free, key: leaf.key, ticket: leaf, leafCount: 1,
  ...(earlyStart ? { earlyStart } : {}),
});
const content = (mapNode: MapNode, lod: SpatialNodeContent<MapNode>["lod"]) =>
  render(<>{renderNodeContent({ node: mapNode, label: mapNode.label, lod, aggregate: false, depth: 1, childCount: 0, descendantCount: 0 })}</>).container;

// ADR 0073, seção 6: o adiantável tem a cor do livre e um contorno próprio; pelo MCP, também o ✦.
describe("card do adiantável no mapa", () => {
  it.each(["full", "compact", "chip", "dot"] as const)("%s: a marca do contorno está no card, e a situação escrita é Adiantável", (lod) => {
    const container = content(node({ viaMcp: false }), lod);
    expect(container.querySelector(".node-early-start")).not.toBeNull();
    if (lod === "full") expect(container).toHaveTextContent("Adiantável");
  });

  it("marcada pelo MCP: o ✦, com a dica", () => {
    const container = content(node({ viaMcp: true }), "full");
    const star = container.querySelector(".node-early-start-ai");
    expect(star).toHaveTextContent("✦");
    expect(star).toHaveAttribute("title", "Marcado como adiantável pelo MCP");
  });

  it("marcada por uma pessoa: sem ✦", () => {
    expect(content(node({ viaMcp: false }), "full").querySelector(".node-early-start-ai")).toBeNull();
  });

  it("sem a marca: nada", () => {
    expect(content(node(undefined), "full").querySelector(".node-early-start")).toBeNull();
  });
});
