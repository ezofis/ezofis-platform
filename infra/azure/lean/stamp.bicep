targetScope = 'resourceGroup'

param prefix string
param environment string
param location string
param planSku string
param deploySlot bool = false
param postgresSku string
param postgresStorageGb int
param postgresVersion string
param postgresAdminLogin string
@secure()
param postgresAdminPassword string
param allowedClientIps array
param tags object

@description('Also create the optional companion-services VM (OCR and the Office viewer).')
param deployVm bool = false
@description('Set false once the real compose and App Settings are on the web app, so re-running this template cannot reset them.')
param manageWebAppConfig bool = true
param vmSku string = 'Standard_E2as_v7'
param vmAdminUsername string = 'ezofis'
param vmSshPublicKey string = ''
param vmAdminSourceIps array = []
param vmWebAppOutboundIps array = []
param vmAutoShutdown bool = true
param vmShutdownTime string = '1900'
param vmShutdownTimeZone string = 'Eastern Standard Time'

var name = '${prefix}-${environment}'
var storageName = toLower(replace('${prefix}${environment}sa', '-', ''))

// ---- App Service: one Linux plan, one web app (the live compose is applied by .github/scripts/deploy-azure-compose.sh) ----
resource plan 'Microsoft.Web/serverfarms@2023-12-01' = {
  name: '${name}-plan'
  location: location
  kind: 'linux'
  sku: { name: planSku }
  properties: { reserved: true }
  tags: tags
}

resource app 'Microsoft.Web/sites@2023-12-01' = {
  name: '${name}-app'
  location: location
  kind: 'app,linux,container'
  tags: tags
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: manageWebAppConfig ? {
      // A harmless placeholder; the deploy script switches this to the multi-container compose (app, api, agents, redis).
      linuxFxVersion: 'DOCKER|mcr.microsoft.com/appsvc/staticsite:latest'
      alwaysOn: true
      http20Enabled: true
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      appSettings: [
        { name: 'WEBSITES_ENABLE_APP_SERVICE_STORAGE', value: 'false' }
      ]
    } : null
  }
}

// ---- Staging slot (prod): a second copy of the app with its own address; swapping it with production is the release step ----
// Only the slot's existence is managed here. Its containers and App Settings are written by the deploy workflows and apply scripts.
resource stagingSlot 'Microsoft.Web/sites/slots@2023-12-01' = if (deploySlot) {
  parent: app
  name: 'staging'
  location: location
  kind: 'app,linux,container'
  tags: tags
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      linuxFxVersion: 'sitecontainers'
      alwaysOn: true
      http20Enabled: true
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
    }
  }
}

// ---- Postgres: one flexible server, public access with a firewall (same as Burgr and WatchFox) ----
resource pg 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: '${name}-pg'
  location: location
  tags: tags
  sku: {
    name: postgresSku
    tier: 'Burstable'
  }
  properties: {
    version: postgresVersion
    administratorLogin: postgresAdminLogin
    administratorLoginPassword: postgresAdminPassword
    storage: {
      storageSizeGB: postgresStorageGb
      autoGrow: 'Enabled'
    }
    backup: {
      backupRetentionDays: 7
      geoRedundantBackup: 'Disabled'
    }
    highAvailability: { mode: 'Disabled' }
    network: { publicNetworkAccess: 'Enabled' }
  }
}

// The agents use pgvector. Nothing else needs an extension.
resource pgExtensions 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: pg
  name: 'azure.extensions'
  properties: {
    value: 'VECTOR'
    source: 'user-override'
  }
}

// 0.0.0.0 means "Azure services" (the web app). Add office or CI addresses through allowedClientIps.
resource allowAzure 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = {
  parent: pg
  name: 'AllowAzureServices'
  properties: {
    startIpAddress: '0.0.0.0'
    endIpAddress: '0.0.0.0'
  }
  dependsOn: [ pgExtensions ]
}

resource clientIps 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = [for (ip, i) in allowedClientIps: {
  parent: pg
  name: 'client-${i}'
  properties: {
    startIpAddress: ip
    endIpAddress: ip
  }
  dependsOn: [ allowAzure ]
}]

// Tenant databases are created by the API at signup. These two are the shared ones.
resource catalogDb 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: pg
  name: 'ezofis_catalog_new'
  dependsOn: [ clientIps ]
}

resource orchestratorDb 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: pg
  name: 'orchestrator'
  dependsOn: [ catalogDb ]
}

// ---- Storage: documents (the API creates one container per tenant) ----
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageName
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  tags: tags
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    supportsHttpsTrafficOnly: true
    accessTier: 'Hot'
  }
}

// ---- Azure OpenAI: the account only. Model deployments are created after checking quota (they cost nothing until used). ----
resource openai 'Microsoft.CognitiveServices/accounts@2024-10-01' = {
  name: '${name}-ai'
  location: location
  kind: 'OpenAI'
  sku: { name: 'S0' }
  tags: tags
  properties: {
    customSubDomainName: '${name}-ai'
    publicNetworkAccess: 'Enabled'
  }
}

output webAppHost string = app.properties.defaultHostName
output postgresHost string = pg.properties.fullyQualifiedDomainName
output storageAccount string = storage.name
output openAiEndpoint string = openai.properties.endpoint

// ---- Optional: companion services VM (stop it outside test hours) ----
module vm 'vm.bicep' = if (deployVm) {
  name: 'vm-${environment}'
  params: {
    prefix: prefix
    environment: environment
    location: location
    vmSku: vmSku
    adminUsername: vmAdminUsername
    sshPublicKey: vmSshPublicKey
    adminSourceIps: vmAdminSourceIps
    webAppOutboundIps: vmWebAppOutboundIps
    autoShutdown: vmAutoShutdown
    shutdownTime: vmShutdownTime
    shutdownTimeZone: vmShutdownTimeZone
    tags: tags
  }
}

output vmHost string = vm.?outputs.vmHost ?? ''
