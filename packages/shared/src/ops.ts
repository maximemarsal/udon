import { z } from "zod";
import { isPosition } from "./factories";
import { MAX_AUTOMATION_ACTIONS, MAX_AUTOMATION_MESSAGE, MAX_AUTOMATION_NAME, MAX_AUTOMATIONS, MAX_FORMULA_LENGTH, MAX_OPTIONS } from "./limits";
import { isTimeZone } from "./reminders";
import {
  CALCULATIONS,
  FILTER_OPERATORS,
  OPTION_COLORS,
  PAGE_FONTS,
  PROPERTY_TYPES,
  RELATION_ROLES,
  ROLLUP_FUNCTIONS,
  STATUS_GROUPS,
  VIEW_TYPES,
} from "./types";

const ACCESS_LEVELS = ["none", "read", "comment", "write", "full"] as const;

const id = z.uuid();
const position = z.string().max(200).refine(isPosition, "Position invalide.");
const title = z.string().max(2_000);
const name = z.string().min(1).max(200);

const automationTrigger = z.discriminatedUnion("type", [
  z.object({ type: z.literal("row_added") }).strict(),
  z.object({ type: z.literal("property_changed"), propertyId: id, to: z.union([z.string().max(64), z.boolean()]).optional() }).strict(),
]);
const automation = z
  .object({
    id: id,
    name: z.string().max(MAX_AUTOMATION_NAME),
    paused: z.literal(true).optional(),
    trigger: automationTrigger,
    actions: z
      .array(
        z.discriminatedUnion("type", [
          // Checked against the property when it runs, as a button's values are.
          z.object({ type: z.literal("set"), propertyId: id, value: z.lazy(() => propValue) }).strict(),
          z
            .object({
              type: z.literal("notify"),
              people: z.array(z.string().min(1).max(64)).max(50),
              propertyIds: z.array(id).max(10),
              message: z.string().max(MAX_AUTOMATION_MESSAGE),
            })
            .strict(),
        ]),
      )
      .min(1)
      .max(MAX_AUTOMATION_ACTIONS),
    timeZone: z.string().max(64).refine(isTimeZone).optional(),
  })
  .strict();

const fileRef = z.object({
  id,
  name: z.string().min(1).max(300),
  url: z.string().min(1).max(2_000),
  size: z.number().int().min(0),
  mime: z.string().max(200),
});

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
    // Checked against the offered reminders by the property; who is reminded is decided by the reducer.
    reminder: z.object({ before: z.number().int().min(0), timeZone: z.string().max(64), by: z.string().max(200).optional() }).optional(),
  }),
  z.array(fileRef).max(50),
]);

/** Configurations accept keys this version does not know, but not arbitrary amounts of them. */
const MAX_CONFIG_BYTES = 256 * 1024;
const MAX_FILTER_DEPTH = 5;
const bounded = (config: unknown) => JSON.stringify(config).length <= MAX_CONFIG_BYTES;

const optionId = z.string().min(1).max(64);
const option = z.object({
  id: optionId,
  name: z.string().min(1).max(200),
  color: z.enum(OPTION_COLORS),
  group: z.enum(STATUS_GROUPS).optional(),
});

/**
 * A change to a configuration: what it names is set, what it sets to `null` is taken away, and the
 * rest stays. Taking a setting away is how undoing gives back a configuration that did not have it.
 */
function patchOf<S extends Record<string, z.ZodType>>(shape: S) {
  const nullable = Object.fromEntries(Object.entries(shape).map(([key, schema]) => [key, schema.nullable()]));
  return z
    .object(nullable as { [K in keyof S]: z.ZodNullable<S[K]> })
    .loose()
    .refine(bounded, "configuration too large");
}

const propertyConfigShape = {
  options: z.array(option).max(MAX_OPTIONS).optional(),
  numberFormat: z.enum(["number", "integer", "percent", "euro", "dollar"]).optional(),
  databaseId: id.optional(),
  reverseOf: id.optional(),
  pairedId: id.optional(),
  limit: z.literal(1).optional(),
  role: z.enum(RELATION_ROLES).optional(),
  relationId: id.optional(),
  targetId: id.optional(),
  aggregate: z.enum(ROLLUP_FUNCTIONS).optional(),
  expression: z.string().max(MAX_FORMULA_LENGTH).optional(),
  prefix: z.string().max(20).optional(),
  label: z.string().max(100).optional(),
  actions: z.array(z.object({ propertyId: id, value: propValue })).max(20).optional(),
};
const propertyConfig = z.object(propertyConfigShape).loose().refine(bounded, "configuration too large");
const propertyConfigPatch = patchOf(propertyConfigShape);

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

const viewConfigShape = {
  properties: z
    .array(z.object({ id, visible: z.boolean(), width: z.number().min(40).max(2_000).optional() }))
    .max(500)
    .optional(),
  sorts: z.array(z.object({ propertyId: id, direction: z.enum(["asc", "desc"]) })).max(20).optional(),
  filter: filterGroup.nullable().optional(),
  groupBy: id.nullable().optional(),
  dateBy: id.nullable().optional(),
  calculations: z.record(id, z.enum(CALCULATIONS)).optional(),
  hiddenGroups: z.array(z.string().max(200)).max(500).optional(),
  hideEmptyGroups: z.boolean().optional(),
  defaultTemplate: id.nullable().optional(),
  cardCover: z.string().max(64).nullable().optional(),
  cardSize: z.enum(["small", "medium", "large"]).optional(),
  timelineScale: z.enum(["week", "month", "quarter"]).optional(),
  shiftDependents: z.boolean().optional(),
  chartType: z.enum(["bar", "horizontal", "line", "donut"]).optional(),
  chartMeasure: z.enum(["count", "sum", "average"]).optional(),
  chartMeasureBy: id.nullable().optional(),
  formTitle: z.string().max(200).optional(),
  formDescription: z.string().max(2_000).optional(),
  formRequired: z.array(id).max(500).optional(),
  formToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/).nullable().optional(),
  formBy: z.string().max(64).nullable().optional(),
};
const viewConfig = z.object(viewConfigShape).loose().refine(bounded, "configuration too large");
const viewConfigPatch = patchOf(viewConfigShape);

const pageAccess = z.object({
  restricted: z.boolean(),
  members: z.enum(["read", "comment", "write", "full"]).nullable().optional(),
  grants: z.record(z.string().min(1).max(64), z.enum(ACCESS_LEVELS)).refine((grants) => Object.keys(grants).length <= 500),
  publicToken: z.string().min(16).max(128).nullable().optional(),
});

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
    /** A template of the database the page is created in. */
    template: z.literal(true).optional(),
    /** A teamspace, at the top level only. */
    teamspace: z.literal(true).optional(),
  }),
  z.object({
    type: z.literal("page.update"),
    id,
    patch: z.object({
      title: title.optional(),
      icon: z.string().max(64).nullable().optional(),
      cover: z.string().max(2_000).nullable().optional(),
      // Merged into the page's format: two people changing two settings at once both see theirs kept.
      format: z
        .object({ fullWidth: z.boolean().optional(), smallText: z.boolean().optional(), font: z.enum(PAGE_FONTS).optional(), locked: z.boolean().optional() })
        .strict()
        .optional(),
      // A database's automations, by id: each given is set (a new one at the end), null removes it. Two
      // people changing two automations at once both see theirs kept, as with the format.
      automations: z
        .record(id, automation.nullable())
        .refine((changes) => Object.keys(changes).length <= MAX_AUTOMATIONS, "too many automations")
        .refine((changes) => Object.entries(changes).every(([key, value]) => value === null || value.id === key), "an automation is set under its own id")
        .optional(),
    }),
  }),
  z.object({ type: z.literal("page.setProps"), id, props: z.record(id, propValue) }),
  z.object({ type: z.literal("page.move"), id, parentId: id.nullable(), position }),
  z.object({ type: z.literal("page.trash"), id }),
  z.object({ type: z.literal("page.restore"), id }),
  // Permanent: removes a page that is in the trash, with everything inside it.
  z.object({ type: z.literal("page.delete"), id }),
  z.object({ type: z.literal("page.setAccess"), id, access: pageAccess.nullable() }),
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
      config: propertyConfigPatch.optional(),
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
    patch: z.object({
      name: option.shape.name.optional(),
      color: option.shape.color.optional(),
      group: option.shape.group,
      /** Moves the option right before this one, or to the end with `null`. */
      before: optionId.nullable().optional(),
    }),
  }),
  z.object({ type: z.literal("option.delete"), propertyId: id, optionId }),
  z.object({
    type: z.literal("view.create"),
    id,
    databaseId: id,
    linkId: id.nullable().optional(),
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
      config: viewConfigPatch.optional(),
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
