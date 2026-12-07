import {
  byPosition,
  checkFormula,
  createValueContext,
  formatNumber,
  FORMULA_FUNCTIONS,
  formulaProblem,
  isDateValue,
  readValue,
  type Property,
  isLiveRow,
} from "@app/shared";
import { Dialog } from "radix-ui";
import { useMemo, useRef, useState } from "react";
import { locale, t, translateRemote } from "../i18n";
import { mutate, useStore } from "../lib/store";
import { Button, cx, menuLabel } from "../ui";
import { formatDate, propertyMeta } from "./meta";

/** How to call the functions people reach for most. The others are listed by name. */
const help: Record<string, string> = {
  if: t("if(condition, alors, sinon)"),
  ifs: t("ifs(condition 1, valeur 1, condition 2, valeur 2, …, sinon)"),
  prop: t('prop("Nom") : la valeur d\'une autre propriété de la ligne'),
  empty: t("empty(valeur) : vrai quand il n'y a rien"),
  and: t("and(a, b, …) : vrai si tout est vrai"),
  or: t("or(a, b, …) : vrai si l'un est vrai"),
  not: t("not(valeur)"),
  round: t("round(nombre, décimales)"),
  floor: t("floor(nombre) : arrondi vers le bas"),
  ceil: t("ceil(nombre) : arrondi vers le haut"),
  abs: t("abs(nombre)"),
  sum: t("sum(a, b, …) ou liste.sum()"),
  average: t("average(a, b, …) ou liste.average()"),
  min: "min(a, b, …)",
  max: "max(a, b, …)",
  length: t("length(texte ou liste)"),
  lower: t("lower(texte)"),
  upper: t("upper(texte)"),
  contains: t("contains(texte ou liste, valeur cherchée)"),
  replace: t("replace(texte, ancien, nouveau)"),
  concat: "concat(a, b, …)",
  join: t('join(liste, ", ")'),
  format: t("format(valeur) : en texte"),
  toNumber: t("toNumber(valeur) : en nombre"),
  now: t("now() : maintenant"),
  today: t("today() : aujourd'hui"),
  dateAdd: t('dateAdd(date, 7, "jours")'),
  dateSubtract: t('dateSubtract(date, 1, "mois")'),
  dateBetween: t('dateBetween(fin, début, "jours") : écart entre deux dates'),
  formatDate: t('formatDate(date, "DD/MM/YYYY")'),
  year: "year(date)",
  month: t("month(date) : de 1 à 12"),
  day: t("day(date) : jour de la semaine, 1 pour lundi"),
  date: t("date(date) : jour du mois"),
  map: t("liste.map(current.prop(\"Prix\")) : transforme chaque élément"),
  filter: t("liste.filter(current > 10) : garde ceux qui correspondent"),
  find: t("liste.find(condition) : le premier qui correspond"),
  some: t("liste.some(condition)"),
  every: t("liste.every(condition)"),
  first: t("liste.first()"),
  last: t("liste.last()"),
  unique: t("liste.unique()"),
  sort: t("liste.sort()"),
  id: t("id() : identifiant de la ligne"),
};

export function FormulaDialog({ property, properties, onClose }: { property: Property; properties: Property[]; onClose(): void }) {
  const records = useStore((state) => state.records);
  const members = useStore((state) => state.members);
  const [expression, setExpression] = useState(property.config.expression ?? "");
  const [hint, setHint] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const others = [...properties].sort(byPosition).filter((item) => item.id !== property.id && item.type !== "button");

  const sample = useMemo(
    () =>
      Object.values(records.pages)
        .filter((page) => page.databaseId === property.databaseId && isLiveRow(page))
        .sort(byPosition)[0],
    [records.pages, property.databaseId],
  );

  // The formula is tried on the first row as it is typed: a result, or the reason there is none.
  const outcome = useMemo(() => {
    if (expression.trim() === "") return { error: null, text: "" };
    const syntax = checkFormula(expression);
    if (syntax) return { error: syntax.message, text: "" };
    if (!sample) return { error: null, text: "" };
    const trial: Property = { ...property, type: "formula", config: { ...property.config, expression } };
    const values = createValueContext(records, members);
    const value = readValue(sample, trial, values);
    const error = formulaProblem(sample, trial, values);
    const text =
      value === null ? t("vide") : typeof value === "number" ? formatNumber(value, property.config, locale) : typeof value === "boolean" ? (value ? t("vrai") : t("faux")) : isDateValue(value) ? formatDate(value) : String(value);
    return { error, text };
  }, [expression, sample, records, members, property]);

  const insert = (text: string, caretBack = 0) => {
    const element = area.current;
    const from = element?.selectionStart ?? expression.length;
    const to = element?.selectionEnd ?? expression.length;
    setExpression(expression.slice(0, from) + text + expression.slice(to));
    requestAnimationFrame(() => {
      element?.focus();
      const caret = from + text.length - caretBack;
      element?.setSelectionRange(caret, caret);
    });
  };

  const save = () => {
    if (checkFormula(expression) && expression.trim() !== "") return;
    if (expression !== (property.config.expression ?? "")) mutate([{ type: "property.update", id: property.id, patch: { config: { expression: expression.trim() } } }]);
    onClose();
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content
          aria-describedby={undefined}
          className="pop fixed left-1/2 top-[12vh] z-50 flex max-h-[76vh] w-[min(680px,calc(100vw-24px))] -translate-x-1/2 flex-col rounded-xl bg-raised shadow-pop"
          onKeyDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <Dialog.Title className="px-4 pt-3.5 text-sm font-medium">{t("Formule de « {name} »", { name: property.name })}</Dialog.Title>
          <div className="px-4 pt-2">
            <textarea
              ref={area}
              autoFocus
              rows={4}
              value={expression}
              spellCheck={false}
              aria-label={t("Formule")}
              placeholder={t('Par exemple : prop("Quantité") * prop("Prix")')}
              className={cx("block w-full resize-y rounded-md border bg-bg px-3 py-2 font-mono text-[13px] leading-relaxed placeholder:text-faint focus:ring-2", outcome.error ? "border-danger focus:ring-danger/20" : "border-line-strong focus:border-accent focus:ring-accent/20")}
              onChange={(event) => setExpression(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) save();
              }}
            />
            <p className={cx("min-h-5 pt-1.5 text-xs", outcome.error ? "text-danger" : "text-muted")} role="status">
              {outcome.error !== null ? translateRemote(outcome.error) : hint ? hint : outcome.text ? t("Résultat pour « {row} » : {result}", { row: sample?.title || t("la première ligne"), result: outcome.text }) : t("Le résultat de la première ligne s'affiche ici pendant la saisie.")}
            </p>
          </div>
          <div className="mt-1 grid min-h-0 flex-1 grid-cols-2 gap-2 border-t border-line px-2">
            <div className="min-h-0 overflow-y-auto py-1">
              <div className={menuLabel}>{t("Propriétés")}</div>
              {others.map((item) => {
                const Icon = propertyMeta[item.type].icon;
                return (
                  <button key={item.id} type="button" className="flex h-7 w-full items-center gap-2 rounded px-2 text-left text-sm hover:bg-hover" onClick={() => insert(`prop("${item.name.replace(/"/g, '\\"')}")`)}>
                    <Icon className="size-4 flex-none text-muted" strokeWidth={1.75} />
                    <span className="truncate">{item.name}</span>
                  </button>
                );
              })}
            </div>
            <div className="min-h-0 overflow-y-auto py-1" onMouseLeave={() => setHint(null)}>
              <div className={menuLabel}>{t("Fonctions")}</div>
              <div className="flex flex-wrap gap-1 px-2 pb-2">
                {FORMULA_FUNCTIONS.map((name) => (
                  <button
                    key={name}
                    type="button"
                    className="h-6 rounded border border-line px-1.5 font-mono text-xs text-muted hover:bg-hover hover:text-ink"
                    onMouseEnter={() => setHint(help[name] ?? `${name}(…)`)}
                    onFocus={() => setHint(help[name] ?? `${name}(…)`)}
                    onClick={() => insert(`${name}()`, 1)}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2.5">
            <span className="flex-1 text-xs text-faint">{t("+ − * / pour calculer, + pour assembler du texte, == pour comparer.")}</span>
            <Button onClick={onClose}>{t("Annuler")}</Button>
            <Button variant="primary" disabled={Boolean(outcome.error && expression.trim() !== "" && checkFormula(expression))} onClick={save}>
              {t("Enregistrer")}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
