// Azure timers that start the error-watch workflows on GitHub, because GitHub's own cron skips runs.
// Two Logic Apps (Consumption, about a cent a month): one starts "Error watch" every 3 hours, one starts the daily digest.
// Each makes one HTTPS call to GitHub's workflow_dispatch API with a fine-grained token (Actions: read and write, this repo only).
// The token is a secure parameter: it is never shown in the portal or in run history.
param location string = resourceGroup().location
param repo string = 'ezofis/ezofis-platform'
param ref string = 'main'
@secure()
param githubToken string

var jobs = [
  {
    name: 'ezofis-errorwatch-3h'
    workflowFile: 'error-watch.yml'
    // every 3 hours at :07 UTC (the same slots the GitHub cron used)
    schedule: { hours: [ 0, 3, 6, 9, 12, 15, 18, 21 ], minutes: [ 7 ] }
  }
  {
    name: 'ezofis-errorwatch-digest'
    workflowFile: 'error-watch-digest.yml'
    // 00:30 UTC = 06:00 India time
    schedule: { hours: [ 0 ], minutes: [ 30 ] }
  }
]

resource timers 'Microsoft.Logic/workflows@2019-05-01' = [for j in jobs: {
  name: j.name
  location: location
  properties: {
    state: 'Enabled'
    parameters: {
      githubToken: { value: githubToken }
    }
    definition: {
      '$schema': 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#'
      contentVersion: '1.0.0.0'
      parameters: {
        githubToken: { type: 'securestring' }
      }
      triggers: {
        Recurrence: {
          type: 'Recurrence'
          recurrence: {
            frequency: 'Day'
            interval: 1
            timeZone: 'UTC'
            schedule: j.schedule
          }
        }
      }
      actions: {
        StartWorkflow: {
          type: 'Http'
          runtimeConfiguration: { secureData: { properties: [ 'inputs', 'outputs' ] } }   // keeps the token out of run history
          inputs: {
            method: 'POST'
            uri: 'https://api.github.com/repos/${repo}/actions/workflows/${j.workflowFile}/dispatches'
            headers: {
              Accept: 'application/vnd.github+json'
              'X-GitHub-Api-Version': '2022-11-28'
              'User-Agent': 'ezofis-errorwatch-trigger'
              Authorization: '@{concat(\'Bearer \', parameters(\'githubToken\'))}'
            }
            body: {
              ref: ref
              inputs: { dry_run: 'false' }
            }
            retryPolicy: { type: 'exponential', count: 4, interval: 'PT30S' }
          }
        }
      }
    }
  }
}]
