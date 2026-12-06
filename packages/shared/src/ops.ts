import { z } from "zod";
import { FILTER_OPERATORS, OPTION_COLORS, PROPERTY_TYPES, VIEW_TYPES } from "./types";

const id = z.uuid();
const position = z.string().min(1).max(200);
const title = z.string().max(2_000);
const name = z.string().min(1).max(200);

const propValue = z.union([
  z.null(),
  z.string().max(20_000),
  z.number(),
  z.boolean(),
  z.array(z.string().max(200)).max(500),
  z.object({
    start: z.string().max(40),
    end: z.string().max(40).nullable().optional(),
    includeTime: z.boolean().optional(),
  }),
]);

/** Configurations accept keys this version does not know, but not arbitrary amounts of them. */
const MAX_CONFIG_BYTES = 256 * 1024;
const MAX_FILTER_DEPTH = 5;
const bounded = (config: unknown) => JSON.stringify(config).length <= MAX_CONFIG_BYTES;

const optionId = z.string().min(1).max(64);
const option = z.object({ id: optionId, name: z.string().min(1).max(200), color: z.enum(OPTION_COLORS) });
export const MAX_OPTIONS = 500;

const propertyConfig = z
  .object({
    options: z.array(option).max(MAX_OPTIONS).optional(),
    numberFormat: z.enum(["number", "integer", "percent", "euro", "dollar"]).optional(),
  })
  .loose()
  .refine(bounded, "configuration too large");

const filterCondition = z.object({
  propertyId: id,
  operator: z.enum(FILTER_OPERATORS),
  value: propValue.optional(),
});

type FilterGroupInput = {
  combinator: "and" | "or";
  conditions: (z.infer<typeof filterCondition> | FilterGroupInput)[];
};

/** Groups nest a few levels at most: deeper input is refused before anything recurses into it. */
function filterGroupOfDepth(depth: number): z.ZodType<FilterGroupInput> {
  return z.object({
    combinator: z.enum(["and", "or"]),
    conditions: z.array(depth <= 1 ? filterCondition : z.union([filterCondition, filterGroupOfDepth(depth - 1)])).max(100),
  });
}
const filterGroup = filterGroupOfDepth(MAX_FILTER_DEPTH);

const viewConfig = z
  .object({
    properties: z
      .array(z.object({ id, visible: z.boolean(), width: z.number().min(40).max(2_000).optional() }))
      .max(500)
      .optional(),
    sorts: z.array(z.object({ propertyId: id, direction: z.enum(["asc", "desc"]) })).max(20).optional(),
    filter: filterGroup.nullable().optional(),
    groupBy: id.nullable().optional(),
  })
  .loose()
  .refine(bounded, "configuration too large");

export const opSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("page.create"),
    id,
    parentId: id.nullable(),
    kind: z.enum(["page", "database"]),
    title: title.optional(),
    icon: z.string().max(64).nullable().optional(),
    position,
    props: z.record(id, propValue).optional(),
  }),
  z.object({
    type: z.literal("page.update"),
    id,
    patch: z.object({ title: title.optional(), icon: z.string().max(64).nullable().optional() }),
  }),
  z.object({ type: z.literal("page.setProps"), id, props: z.record(id, propValue) }),
  z.object({ type: z.literal("page.move"), id, parentId: id.nullable(), position }),
  z.object({ type: z.literal("page.trash"), id }),
  z.object({ type: z.literal("page.restore"), id }),
  z.object({
    type: z.literal("property.create"),
    id,
    databaseId: id,
    name,
    propertyType: z.enum(PROPERTY_TYPES),
    config: propertyConfig.optional(),
    position,
  }),
  z.object({
    type: z.literal("property.update"),
    id,
    patch: z.object({
      name: name.optional(),
      propertyType: z.enum(PROPERTY_TYPES).optional(),
      config: propertyConfig.optional(),
      position: position.optional(),
    }),
  }),
  z.object({ type: z.literal("property.delete"), id }),
  // Options change one at a time, so two people editing the same list never overwrite each other.
  z.object({ type: z.literal("option.create"), propertyId: id, option }),
  z.object({
    type: z.literal("option.update"),
    propertyId: id,
    optionId,
    patch: z.object({ name: option.shape.name.optional(), color: option.shape.color.optional() }),
  }),
  z.object({ type: z.literal("option.delete"), propertyId: id, optionId }),
  z.object({
    type: z.literal("view.create"),
    id,
    databaseId: id,
    name,
    viewType: z.enum(VIEW_TYPES),
    config: viewConfig.optional(),
    position,
  }),
  z.object({
    type: z.literal("view.update"),
    id,
    patch: z.object({
      name: name.optional(),
      viewType: z.enum(VIEW_TYPES).optional(),
      config: viewConfig.optional(),
      position: position.optional(),
    }),
  }),
  z.object({ type: z.literal("view.delete"), id }),
]);

export type Op = z.infer<typeof opSchema>;

export const txSchema = z.object({
  workspaceId: id,
  txId: z.string().min(1).max(64),
  ops: z.array(opSchema).min(1).max(500),
});

export type Tx = z.infer<typeof txSchema>;
