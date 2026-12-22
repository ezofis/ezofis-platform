import { useLingui } from '@lingui/react/macro'
import type { SystemTemplate, TemplateModule } from '@/api/v6/templates'
import { splitSteps } from './TemplateSteps'

export type PlanItem = {
  icon: string
  main?: boolean
  name: string
  type: string
  where: string
}

export const MODULE_ICON: Record<TemplateModule, string> = {
  agents: 'lucide:bot',
  folders: 'lucide:folder',
  forms: 'lucide:file-text',
  tables: 'lucide:table-2',
  workflows: 'lucide:workflow',
}

/** What a linked name is: an agent, a form, a policy table or a plain table (same rule as the templates hub). */
const kindOf = (name: string) =>
  /agent|qualifier/i.test(name)
    ? 'agent'
    : /form/i.test(name)
      ? 'form'
      : /policy|matrix|rules|balance/i.test(name)
        ? 'policy'
        : 'table'

/** What a template sets up: the items it creates, settings applied, how it works and what to finish. */
export const useTemplatePlan = (template: SystemTemplate) => {
  const { t } = useLingui()
  const module = template.module
  const steps = splitSteps(template.strip)
  const tags = template.tags.filter((x) => !/test cases/i.test(x))
  const title = template.title

  const whereOf = (k: string): [string, string, string] =>
    k === 'agent'
      ? ['lucide:bot', t`AI agent`, t`My Agents`]
      : k === 'form'
        ? ['lucide:file-text', t`Form`, t`My Forms`]
        : k === 'policy'
          ? ['lucide:scale', t`Policy table`, t`My Tables`]
          : ['lucide:table-2', t`Table`, t`My Tables`]
  const link = (name: string): PlanItem => {
    const [icon, type, where] = whereOf(kindOf(name))
    return { icon, name, type, where }
  }
  const typeName: Record<TemplateModule, string> = {
    agents: t`Agent`,
    folders: t`Folder`,
    forms: t`Form`,
    tables: t`Table`,
    workflows: t`Workflow`,
  }
  const myName: Record<TemplateModule, string> = {
    agents: t`My Agents`,
    folders: t`My Folders`,
    forms: t`My Forms`,
    tables: t`My Tables`,
    workflows: t`My Workflows`,
  }
  const main: PlanItem = {
    icon: MODULE_ICON[module],
    main: true,
    name: title,
    type: typeName[module],
    where: myName[module],
  }

  let connected: PlanItem[] = []
  let settings: [string, string][] = []
  let finish: [string, string][] = []
  if (module === 'workflows') {
    connected = [
      ...tags.map(link),
      {
        icon: 'lucide:folder',
        name: title + ' ' + t`Documents`,
        type: t`Folder`,
        where: t`My Folders`,
      },
    ]
    settings = [
      [t`Starts when`, steps[0] ?? ''],
      [t`Steps`, steps.join(' → ')],
      [t`Approval routing`, t`Limits and approvers come from the policy table`],
      [t`Reminders`, t`Approvers are reminded after 48 hours`],
      [t`Exceptions`, t`Anything that doesn’t match goes to a person`],
      [t`Notifications`, t`Email to whoever needs to act next`],
      [t`Documents`, t`Saved in the folder created with it`],
      [t`Access`, t`Admins can edit · team members can view`],
      [t`Starts as`, t`Draft — nothing runs until you publish`],
    ]
    finish = [
      [
        t`Connect the trigger`,
        t`Point the first step at your inbox or upload folder so documents start flowing in.`,
      ],
      [
        t`Check each agent step`,
        t`Open every agent step and confirm the lookup table it reads from.`,
      ],
      [
        t`Assign approvers`,
        t`Pick the people or roles for each approval step in the policy.`,
      ],
      [
        t`Run a test`,
        t`Send one sample document through and watch it move step by step.`,
      ],
      [
        t`Publish the workflow`,
        t`Switch it from Draft to Published. Live documents start processing.`,
      ],
    ]
  } else if (module === 'agents') {
    connected = tags.map(link)
    settings = [
      [t`Reads`, t`PDF, scans, images and email bodies`],
      [t`Checks against`, tags.slice(1).join(', ') || '—'],
      [t`Confidence`, t`Below 85% goes to a person for review`],
      [t`Missing fields`, t`Sent to a person instead of guessed`],
      [t`Privacy`, t`Personal data is masked in logs`],
      [t`Test cases`, template.tags.find((x) => /test cases/i.test(x)) ?? '—'],
      [t`Starts as`, t`Draft — attach it to a workflow when ready`],
    ]
    finish = [
      [
        t`Review extraction fields`,
        t`Rename, add or remove fields so they match your documents.`,
      ],
      [
        t`Upload a sample document`,
        t`Drop in one real file in the Test panel to see what the agent extracts.`,
      ],
      [
        t`Run the test cases`,
        t`Run the built-in test cases and fix any field that fails.`,
      ],
      [
        t`Tune guardrails`,
        t`Set the confidence threshold and what happens when a field is missing.`,
      ],
      [
        t`Publish and attach`,
        t`Publish the agent and add it as a step in a workflow.`,
      ],
    ]
  } else if (module === 'folders') {
    connected = [
      {
        icon: 'lucide:table-2',
        name: title + ' ' + t`Index`,
        type: t`Field table`,
        where: t`My Tables`,
      },
    ]
    settings = [
      [t`Sub-folders`, steps.join(' › ')],
      [t`Blueprint`, template.badge ?? '—'],
      [t`Versions`, t`Every change keeps the earlier version`],
      [t`Access`, t`Admins full access · team members view and upload`],
      [t`Storage`, t`Default, Google Drive or SharePoint — you choose next`],
    ]
    finish = [
      [
        t`Look through the structure`,
        t`Open the folder and check the sub-folders match how your team files documents.`,
      ],
      [
        t`Confirm auto-index fields`,
        t`These fields are read from each document and used to file it automatically.`,
      ],
      [
        t`Set who can see it`,
        t`Give teams view or edit access. Restricted folders start with admins only.`,
      ],
      [
        t`Add documents`,
        t`Upload files, or connect Google Drive or SharePoint as the storage.`,
      ],
      [
        t`Review retention`,
        t`Check how long documents are kept and when they are archived.`,
      ],
    ]
  } else if (module === 'forms') {
    const lookup = (template.badge ?? '').split(' · ')[1]
    connected = [
      {
        icon: 'lucide:table-2',
        name: title + ' ' + t`Submissions`,
        type: t`Field table`,
        where: t`My Tables`,
      },
      ...(lookup
        ? [link(/policy linked/i.test(lookup) ? t`Approval Policy` : lookup)]
        : []),
    ]
    settings = [
      [t`Fields`, template.badge?.split(' · ')[0] ?? '—'],
      [
        t`Controls`,
        t`Text and number boxes, dropdowns, date pickers, file upload`,
      ],
      [t`Required fields`, t`Marked for you — change any of them`],
      [t`Published to`, template.category],
      [t`Submissions saved to`, title + ' ' + t`Submissions`],
      [t`Starts as`, t`Draft — preview it before sharing`],
    ]
    finish = [
      [
        t`Preview the form`,
        t`Open the preview to see it exactly as people will fill it in.`,
      ],
      [
        t`Adjust fields and rules`,
        t`Mark required fields and edit dropdown options and validation.`,
      ],
      [
        t`Choose where it lives`,
        t`Publish internally for staff, or to a Portal for suppliers and customers.`,
      ],
      [
        t`Connect a workflow`,
        t`Pick the workflow that starts when someone submits the form.`,
      ],
      [t`Publish and share`, t`Activate it, then copy the link or embed code.`],
    ]
  } else {
    settings = [
      [t`Columns`, steps.join(', ')],
      [t`Key column`, (steps[0] ?? '') + ' — ' + t`used for lookups`],
      [t`Duplicates`, t`Rows with the same key are blocked`],
      [t`Starter rows`, t`3 example rows you can delete`],
      [t`Used by`, t`Agents, forms and workflow steps as a lookup`],
      [t`Starts as`, t`Active`],
    ]
    finish = [
      [
        t`Review the columns`,
        t`Rename columns or change their types to match your data.`,
      ],
      [
        t`Bring in your data`,
        t`Import a CSV, paste rows, or connect the ERP sync.`,
      ],
      [
        t`Set the key column`,
        t`Pick the column agents and forms use to look up a row.`,
      ],
      [
        t`Use it somewhere`,
        t`Attach the table as a lookup in an agent, form or workflow step.`,
      ],
    ]
  }

  const items = [main, ...connected]
  const how: [string, string][] =
    module === 'workflows'
      ? steps.map((s, i) => [
          s,
          kindOf(s) === 'agent'
            ? t`An AI agent reads it and pulls out the details`
            : kindOf(s) === 'policy'
              ? t`Rules are checked automatically`
              : i === 0
                ? t`This is where requests come in`
                : i === steps.length - 1
                  ? t`The finished result is sent on`
                  : t`Next step in the process`,
        ])
      : module === 'agents'
        ? [
            [t`Reads the document`, t`PDF, email or scan`],
            [t`Pulls out the fields`, tags[0] ?? ''],
            [
              t`Checks against your records`,
              t`Flags anything that doesn’t match`,
            ],
            [
              t`Sends unclear cases to a person`,
              t`Nothing uncertain goes through on its own`,
            ],
          ]
        : []

  return { connected, finish, how, items, module, steps, tags, title, settings }
}
