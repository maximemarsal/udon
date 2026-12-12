# Udon compared with Notion, AFFiNE, AppFlowy, Docmost and others

Checked on **12 December 2026** against each project's own license file, documentation or pricing page. These things change: follow the links before you decide, and [open an issue](https://github.com/maximemarsal/udon/issues) if something here is out of date or unfair.

Udon is an independent project, not affiliated with any of the companies below. Their names are trademarks of their respective owners.

## What "fully open source" means here

Three different models are often called "open source":

| Model | What you get | Examples |
| --- | --- | --- |
| **Fully open source** | All of the code under a license approved by the [Open Source Initiative](https://opensource.org/licenses) | Udon |
| **Open core** | An open-source base, and other features under a commercial license | Docmost, AFFiNE (source-available server) |
| **Source available** | You can read the code, but the license restricts how you use it | Outline, Anytype, NocoDB |

None of these is dishonest: paying developers is a fair reason to sell a license. What matters is knowing which one you are installing.

## License and price

| Project | License | Free when self-hosted |
| --- | --- | --- |
| **Udon** | [AGPL-3.0](../LICENSE) for everything | Everything, unlimited seats |
| **Notion** | Proprietary | Cannot be self-hosted. [Plans](https://www.notion.com/pricing) are billed per seat, with a limited free plan |
| **AFFiNE** | [MIT](https://github.com/toeverything/AFFiNE/blob/canary/LICENSE), except the server, which AFFiNE calls ["source-available"](https://affine.pro/pricing). Its [Enterprise Edition license](https://github.com/toeverything/AFFiNE/blob/canary/packages/backend/server/LICENSE) says it does not cover what ships in the Community Edition | Up to [10 seats per workspace](https://docs.affine.pro/self-host-affine/features/basic-user-quota); a Team license beyond that |
| **AppFlowy** | [AGPL-3.0](https://github.com/AppFlowy-IO/AppFlowy/blob/main/LICENSE) for the apps. The AGPL server is [archived](https://github.com/AppFlowy-IO/AppFlowy-Cloud); the current one has a [commercial license](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial) | [One user seat per instance, plus up to 3 guest editors](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#appflowy-self-hosted-free-tier) |
| **Docmost** | [AGPL-3.0 core](https://github.com/docmost/docmost#license), with Enterprise folders under their own license | The Community edition. Its [Business plan](https://docmost.com/pricing) lists databases, page-level permissions, two-factor sign-in, API keys and single sign-on |
| **Outline** | [Business Source License 1.1](https://github.com/outline/outline/blob/main/LICENSE), which becomes Apache-2.0 after a few years | Yes, but not to offer it as a competing service |
| **Anytype** | [Any Source Available License 1.0](https://github.com/anyproto/anytype-ts) for the desktop app | Non-commercial use, or commercial use on allowed networks |
| **NocoDB** | [Sustainable Use License](https://github.com/nocodb/nocodb) since January 2026 | Internal business use, or non-commercial use |

## What is in Udon

All of this is free and needs no key:

| | Udon |
| --- | --- |
| Block editor, synced blocks, columns, equations | ✅ |
| Databases | ✅ 22 property types, relations, rollups, formulas |
| Database views | ✅ Table, board, calendar, timeline, gallery, list, chart, form |
| Automations, sub-items, dependencies | ✅ |
| Real-time collaboration, comments, page history | ✅ |
| Permissions per page, guests, public links | ✅ |
| Two-factor authentication | ✅ |
| REST API and signed webhooks | ✅ |
| Import from Notion | ✅ |
| Google sign-in | ✅ |

## What Udon does not have

| | Use instead, for example |
| --- | --- |
| Offline editing | AFFiNE, AppFlowy, Anytype |
| Desktop and mobile apps | Notion, AFFiNE, AppFlowy, Anytype |
| Whiteboard | AFFiNE |
| Built-in AI | Notion, AFFiNE, AppFlowy |
| SAML or OIDC single sign-on | Notion or Docmost, on a paid plan |
| Years of production use | Any of the above |

## Which one should you choose?

- **Notion** if you want the most complete product and do not mind a hosted, proprietary service.
- **AFFiNE** if you want documents and a whiteboard in one place, and work offline.
- **AppFlowy** if you want native apps, offline-first.
- **Docmost** or **Outline** if you mainly need a team wiki.
- **Anytype** if you want private, local-first notes.
- **NocoDB** if you want a spreadsheet interface over a SQL database.
- **Udon** if you want documents and relational databases on your own server, for the whole team, with no paid edition.
