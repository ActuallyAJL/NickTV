// NickTV — everything only NickTV uses. Resource-group scope (rg-nicktv-prod, created by
// ../deployment/main.bicep). Deploy with scripts/deployAzure.ps1, or as a module of the
// root deployment. Secrets (Discord) are set by the script, never here.
//
//   Static Web App  (Free)                      — React front end.
//   Function App    (Windows Y1 Consumption)   — the /api backend (auth, users, favorites, reviews).
//   Storage account (Standard_LRS)             — Functions runtime + the app's Table Storage.
//
// Free SWA can't link a bring-your-own Function App, so the Function App is standalone and
// the front end calls it by URL; CORS allows the SWA origins.

@description('Region for the Static Web App.')
param location string = 'eastus2'

@description('Region for the Function App, its plan and storage. eastus2 has no Y1 quota on this subscription.')
param functionLocation string = 'centralus'

@description('Shared Azure DNS zone and the resource group it lives in.')
param dnsZoneName string = 'leisurelabs.org'
param dnsZoneResourceGroup string = 'rg-shared-prod'

@description('Custom domain for the front end (a subdomain of the zone). Empty = leave it unbound.')
param customDomain string = 'nicktv.${dnsZoneName}'

@description('GitHub repo whose main branch may deploy code (OIDC, see ciIdentity).')
param githubRepo string = 'ActuallyAJL/NickTV'

resource staticWebApp 'Microsoft.Web/staticSites@2024-04-01' = {
  name: 'stapp-nicktv-prod'
  location: location
  sku: {
    name: 'Free'
    tier: 'Free'
  }
  properties: {}
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'stnicktvprod001'
  location: functionLocation
  sku: {
    name: 'Standard_LRS'
  }
  kind: 'StorageV2'
}

// Windows Consumption: Linux Consumption needs a Dynamic-VM quota that is 0 here.
resource plan 'Microsoft.Web/serverfarms@2023-12-01' = {
  name: 'asp-nicktv-prod-001'
  location: functionLocation
  sku: {
    name: 'Y1'
    tier: 'Dynamic'
  }
}

var storageConnectionString = 'DefaultEndpointsProtocol=https;AccountName=${storage.name};EndpointSuffix=${environment().suffixes.storage};AccountKey=${storage.listKeys().keys[0].value}'

resource functionApp 'Microsoft.Web/sites@2023-12-01' = {
  name: 'func-nicktv-prod-001'
  location: functionLocation
  kind: 'functionapp'
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      use32BitWorkerProcess: false // Required: Node 22+ on Windows won't start in the default 32-bit worker.
      cors: {
        allowedOrigins: concat(
          ['https://${staticWebApp.properties.defaultHostname}'],
          empty(customDomain) ? [] : ['https://${customDomain}']
        )
      }
      // Replaced wholesale on every deploy: deployAzure.ps1 re-applies DISCORD_* afterwards.
      appSettings: [
        { name: 'AzureWebJobsStorage', value: storageConnectionString }
        { name: 'FUNCTIONS_EXTENSION_VERSION', value: '~4' }
        { name: 'FUNCTIONS_WORKER_RUNTIME', value: 'node' }
        { name: 'WEBSITE_NODE_DEFAULT_VERSION', value: '~24' }
        // Required by Windows Consumption: the app's content lives on an Azure Files share.
        { name: 'WEBSITE_CONTENTAZUREFILECONNECTIONSTRING', value: storageConnectionString }
        { name: 'WEBSITE_CONTENTSHARE', value: 'share-nicktv-prod' }
        { name: 'TABLES_CONNECTION_STRING', value: storageConnectionString }
      ]
    }
  }
}

// CNAME in the shared zone (another resource group), hence a module.
module dns 'modules/dns.bicep' = if (!empty(customDomain)) {
  name: 'nicktv-dns-prod'
  scope: resourceGroup(dnsZoneResourceGroup)
  params: {
    zoneName: dnsZoneName
    recordName: replace(customDomain, '.${dnsZoneName}', '')
    target: staticWebApp.properties.defaultHostname
  }
}

resource domain 'Microsoft.Web/staticSites/customDomains@2024-04-01' = if (!empty(customDomain)) {
  parent: staticWebApp
  name: empty(customDomain) ? 'unused' : customDomain
  properties: {
    validationMethod: 'cname-delegation'
  }
  dependsOn: [dns]
}

// CI identity: GitHub Actions on main signs in as this with OIDC (no stored credentials)
// and may deploy to the Static Web App and the Function App only.
resource ciIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-nicktv-github-prod'
  location: location
}

resource ciFederation 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {
  parent: ciIdentity
  name: 'github-main'
  properties: {
    issuer: 'https://token.actions.githubusercontent.com'
    subject: 'repo:${githubRepo}:ref:refs/heads/main'
    audiences: ['api://AzureADTokenExchange']
  }
}

var contributorRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b24988ac-6180-42a0-ab88-20f7382dd24c')

resource ciCanDeploySite 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(staticWebApp.id, ciIdentity.id, contributorRoleId)
  scope: staticWebApp
  properties: {
    roleDefinitionId: contributorRoleId
    principalId: ciIdentity.properties.principalId
    principalType: 'ServicePrincipal' // Avoids a failure while a new identity replicates.
  }
}

resource ciCanDeployApi 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(functionApp.id, ciIdentity.id, contributorRoleId)
  scope: functionApp
  properties: {
    roleDefinitionId: contributorRoleId
    principalId: ciIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

output staticSiteName string = staticWebApp.name
output functionAppName string = functionApp.name
output functionAppHostname string = functionApp.properties.defaultHostName
output ciClientId string = ciIdentity.properties.clientId
