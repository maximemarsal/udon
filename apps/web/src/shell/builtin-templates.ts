import type { Language } from "../i18n";
import type { DescribedPage } from "../lib/templates";

/**
 * The templates the application offers to every workspace: pages a small business starts from.
 * Written in each language rather than through the translations: they are pages, not labels.
 */
export interface BuiltinTemplate {
  id: string;
  icon: string;
  title: string;
  description: string;
  page: DescribedPage;
}

type Text = { fr: string; en: string };

interface Definition {
  id: string;
  icon: string;
  title: Text;
  description: Text;
  markdown: Text;
  database?: {
    title: Text;
    titleName: Text;
    viewName: Text;
    properties: { name: Text; type: string; options?: { name: Text; color: string; group?: string }[] }[];
  };
}

const definitions: Definition[] = [
  {
    id: "meeting",
    icon: "📝",
    title: { fr: "Compte rendu de réunion", en: "Meeting notes" },
    description: { fr: "Ordre du jour, notes, décisions et actions à suivre.", en: "Agenda, notes, decisions and action items." },
    markdown: {
      fr: "**Date :** \n\n**Participants :** \n\n## Ordre du jour\n\n1. \n\n## Notes\n\n- \n\n## Décisions\n\n- \n\n## Actions\n\n- [ ] Qui fait quoi, pour quand",
      en: "**Date:** \n\n**Attendees:** \n\n## Agenda\n\n1. \n\n## Notes\n\n- \n\n## Decisions\n\n- \n\n## Action items\n\n- [ ] Who does what, by when",
    },
  },
  {
    id: "todo",
    icon: "✅",
    title: { fr: "Liste de tâches", en: "To-do list" },
    description: { fr: "Ce qui est à faire aujourd'hui, cette semaine et plus tard.", en: "What to do today, this week and later." },
    markdown: {
      fr: "## Aujourd'hui\n\n- [ ] \n\n## Cette semaine\n\n- [ ] \n\n## Plus tard\n\n- [ ] ",
      en: "## Today\n\n- [ ] \n\n## This week\n\n- [ ] \n\n## Later\n\n- [ ] ",
    },
  },
  {
    id: "clients",
    icon: "🤝",
    title: { fr: "Suivi des clients", en: "Client tracker" },
    description: {
      fr: "Une base des prospects et clients : étape, contact, prochaine relance, montant.",
      en: "A database of leads and clients: stage, contact, next follow-up, amount.",
    },
    markdown: {
      fr: "Une ligne par prospect ou client. Ouvrez une ligne pour y noter les échanges.",
      en: "One row per lead or client. Open a row to keep notes of your exchanges.",
    },
    database: {
      title: { fr: "Clients", en: "Clients" },
      titleName: { fr: "Nom", en: "Name" },
      viewName: { fr: "Tous", en: "All" },
      properties: [
        {
          name: { fr: "Étape", en: "Stage" },
          type: "status",
          options: [
            { name: { fr: "Prospect", en: "Lead" }, color: "gray", group: "todo" },
            { name: { fr: "En discussion", en: "In talks" }, color: "blue", group: "in_progress" },
            { name: { fr: "Devis envoyé", en: "Quote sent" }, color: "yellow", group: "in_progress" },
            { name: { fr: "Client", en: "Client" }, color: "green", group: "done" },
            { name: { fr: "Perdu", en: "Lost" }, color: "red", group: "done" },
          ],
        },
        { name: { fr: "Contact", en: "Contact" }, type: "text" },
        { name: { fr: "E-mail", en: "Email" }, type: "email" },
        { name: { fr: "Téléphone", en: "Phone" }, type: "phone" },
        { name: { fr: "Prochaine relance", en: "Next follow-up" }, type: "date" },
        { name: { fr: "Montant estimé", en: "Estimated amount" }, type: "number" },
      ],
    },
  },
  {
    id: "project",
    icon: "🚀",
    title: { fr: "Gestion de projet", en: "Project tracker" },
    description: {
      fr: "Les tâches d'un projet avec leur statut, responsable, échéance et priorité.",
      en: "The tasks of a project with their status, owner, due date and priority.",
    },
    markdown: {
      fr: "## Objectif\n\nCe que le projet doit apporter, et pour quand.\n\n## Tâches",
      en: "## Goal\n\nWhat the project must bring, and by when.\n\n## Tasks",
    },
    database: {
      title: { fr: "Tâches", en: "Tasks" },
      titleName: { fr: "Tâche", en: "Task" },
      viewName: { fr: "Toutes", en: "All" },
      properties: [
        {
          name: { fr: "Statut", en: "Status" },
          type: "status",
          options: [
            { name: { fr: "À faire", en: "To do" }, color: "gray", group: "todo" },
            { name: { fr: "En cours", en: "In progress" }, color: "blue", group: "in_progress" },
            { name: { fr: "Terminé", en: "Done" }, color: "green", group: "done" },
          ],
        },
        { name: { fr: "Responsable", en: "Owner" }, type: "person" },
        { name: { fr: "Échéance", en: "Due date" }, type: "date" },
        {
          name: { fr: "Priorité", en: "Priority" },
          type: "select",
          options: [
            { name: { fr: "Haute", en: "High" }, color: "red" },
            { name: { fr: "Moyenne", en: "Medium" }, color: "yellow" },
            { name: { fr: "Basse", en: "Low" }, color: "gray" },
          ],
        },
      ],
    },
  },
  {
    id: "procedure",
    icon: "📋",
    title: { fr: "Procédure interne", en: "Internal procedure" },
    description: { fr: "Une façon de faire, écrite une fois pour toute l'équipe.", en: "A way of doing things, written once for the whole team." },
    markdown: {
      fr: "## Objectif\n\nÀ quoi sert cette procédure.\n\n## Qui est concerné\n\n- \n\n## Étapes\n\n1. \n2. \n3. \n\n## Points d'attention\n\n> Ce qu'il ne faut pas oublier.\n\n## Historique\n\n- Créée le ",
      en: "## Purpose\n\nWhat this procedure is for.\n\n## Who it concerns\n\n- \n\n## Steps\n\n1. \n2. \n3. \n\n## Watch out for\n\n> What must not be forgotten.\n\n## History\n\n- Created on ",
    },
  },
  {
    id: "onboarding",
    icon: "👋",
    title: { fr: "Accueil d'un nouvel arrivant", en: "New hire onboarding" },
    description: { fr: "La liste de tout ce qu'il faut préparer, puis faire la première semaine.", en: "Everything to prepare, then do in the first week." },
    markdown: {
      fr: "## Avant l'arrivée\n\n- [ ] Préparer le poste de travail\n- [ ] Créer les comptes\n- [ ] Prévenir l'équipe\n\n## Premier jour\n\n- [ ] Présenter l'équipe\n- [ ] Visiter les locaux\n- [ ] Expliquer les outils\n\n## Première semaine\n\n- [ ] Point d'étape avec le responsable\n\n## Contacts utiles\n\n- ",
      en: "## Before day one\n\n- [ ] Prepare the workstation\n- [ ] Create the accounts\n- [ ] Tell the team\n\n## Day one\n\n- [ ] Introduce the team\n- [ ] Tour the premises\n- [ ] Explain the tools\n\n## First week\n\n- [ ] Check-in with the manager\n\n## Useful contacts\n\n- ",
    },
  },
];

/** The templates as written in `language`. */
export function builtinTemplates(language: Language): BuiltinTemplate[] {
  const pick = (text: Text) => text[language];
  return definitions.map((definition) => ({
    id: definition.id,
    icon: definition.icon,
    title: pick(definition.title),
    description: pick(definition.description),
    page: {
      title: pick(definition.title),
      icon: definition.icon,
      markdown: pick(definition.markdown),
      ...(definition.database
        ? {
            database: {
              title: pick(definition.database.title),
              titleName: pick(definition.database.titleName),
              viewName: pick(definition.database.viewName),
              properties: definition.database.properties.map((property) => ({
                name: pick(property.name),
                type: property.type,
                ...(property.options ? { options: property.options.map((option) => ({ ...option, name: pick(option.name) })) } : {}),
              })),
            },
          }
        : {}),
    },
  }));
}
