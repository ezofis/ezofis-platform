import { useLingui } from '@lingui/react/macro'
import type { SystemTemplate, TemplateModule } from '@/api/v6/templates'
import { splitSteps } from './TemplateSteps'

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

/** What using the template really does, which depends on whether a design is saved with it. */
export const useTemplateOutcome = (module: TemplateModule) => {
  const { t } = useLingui()
  const saved: Record<TemplateModule, string> = {
    agents: t`You get a draft copy of the saved agent.`,
    folders: t`You get a new folder with the saved index fields.`,
    forms: t`It is published right away. If that is not possible, it is saved as a draft.`,
    tables: t`You get a new table with the saved columns and no rows.`,
    workflows: t`It is published right away if it passes the checks, and you are assigned to any step that has nobody. Otherwise it is saved as a draft.`,
  }
  const empty: Record<TemplateModule, string> = {
    agents: t`This template has no saved design yet. You get a draft agent with only its name and purpose.`,
    folders: t`This template has no saved design yet. You get an empty folder; add its fields and sub-folders yourself.`,
    forms: t`This template has no saved design yet. You get an empty form to build yourself.`,
    tables: t`This template has no saved design yet. You get a table with the columns shown on the card and no rows.`,
    workflows: t`This template has no saved design yet. You get an empty workflow draft to build yourself.`,
  }
  return (hasDesign: boolean) => (hasDesign ? saved : empty)[module]
}

/** How a template is meant to work and what is usually left to finish. */
export const useTemplatePlan = (template: SystemTemplate) => {
  const { t } = useLingui()
  const module = template.module
  const steps = splitSteps(template.strip)
  const tags = template.tags.filter((x) => !/test cases/i.test(x))
  const title = template.title
  let finish: [string, string][] = []
  if (module === 'workflows') {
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
        t`If it was saved as a draft, publish it when it is ready.`,
      ],
    ]
  } else if (module === 'agents') {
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

  return { finish, how, module, steps, title }
}
