import type { ItemCategory, ItemMethod } from "@bt/schema";

// Item words shared by the Net worth page (server) and the item form (client). Kept out of
// the "use client" module: a constant exported from one reaches a server component as a proxy.

export const CATEGORY_LABEL: Record<ItemCategory, string> = { electronics: "Electronics", camera: "Camera", watch: "Watch", bike: "Bike", furniture: "Furniture", other: "Other" };
export const METHOD_LABEL: Record<ItemMethod, string> = { straight_line: "Loses value over its life", none: "Keeps its price", manual: "I set what it's worth" };
