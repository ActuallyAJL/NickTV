// NickTV — everything only NickTV uses. Resource-group scope (rg-nicktv-prod).
// Deploy with scripts/deployAzure.ps1, or as a module of the root deployment
// (../deployment/main.bicep). App settings, including secrets, are set by the script, never here.
//
// One Static Web App (Free) holds both the site and its API (api/, managed functions), and one
// storage account holds the schedule and the chat.

@description('Region for the Static Web App and the CI identity.')
param location string = 'eastus2'

@description('Shared Azure DNS zone and the resource group it lives in.')
param dnsZoneName string = 'leisurelabs.org'
param dnsZoneResourceGroup string = 'rg-shared-prod'

@description('Custom domain (a subdomain of the zone). Empty = leave it unbound.')
param customDomain string = 'nicktv.${dnsZoneName}'

@description('OIDC subject prefix of the GitHub repo whose main branch may deploy code.')
param githubSubject string = 'repo:ActuallyAJL/NickTV'

resource site 'Microsoft.Web/staticSites@2024-04-01' = {
  name: 'stapp-nicktv-prod'
  location: location
  sku: {
    name: 'Free'
    tier: 'Free'
  }
  properties: {}
}

// The channel's schedule (api/src/schedule.js) and chat (api/src/chat.js). The API reaches them with a
// connection string, which the script puts in the app settings as TABLE_STORAGE.
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'stnicktvprod'
  location: location
  sku: {
    name: 'Standard_LRS'
  }
  kind: 'StorageV2'
}

resource tableService 'Microsoft.Storage/storageAccounts/tableServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource schedule 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = {
  parent: tableService
  name: 'schedule'
}

resource chat 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = {
  parent: tableService
  name: 'chat'
}

// Each viewer's latest report of how far their picture is from the schedule.
resource viewers 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = {
  parent: tableService
  name: 'viewers'
}

// CNAME in the shared zone (another resource group), hence a module.
module dns 'modules/dns.bicep' = if (!empty(customDomain)) {
  name: 'nicktv-dns-prod'
  scope: resourceGroup(dnsZoneResourceGroup)
  params: {
    zoneName: dnsZoneName
    recordName: replace(customDomain, '.${dnsZoneName}', '')
    target: site.properties.defaultHostname
  }
}

resource domain 'Microsoft.Web/staticSites/customDomains@2024-04-01' = if (!empty(customDomain)) {
  parent: site
  name: empty(customDomain) ? 'unused' : customDomain
  properties: {
    validationMethod: 'cname-delegation'
  }
  dependsOn: [dns]
}

// CI identity: GitHub Actions on main signs in as this with OIDC (no stored credentials)
// and may deploy to the Static Web App only.
resource ciIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-nicktv-github-prod'
  location: location
}

resource ciFederation 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {
  parent: ciIdentity
  name: 'github-main'
  properties: {
    issuer: 'https://token.actions.githubusercontent.com'
    subject: '${githubSubject}:ref:refs/heads/main'
    audiences: ['api://AzureADTokenExchange']
  }
}

var contributorRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b24988ac-6180-42a0-ab88-20f7382dd24c')

resource ciCanDeploySite 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(site.id, ciIdentity.id, contributorRoleId)
  scope: site
  properties: {
    roleDefinitionId: contributorRoleId
    principalId: ciIdentity.properties.principalId
    principalType: 'ServicePrincipal' // Avoids a failure while a new identity replicates.
  }
}

output staticSiteName string = site.name
output storageAccountName string = storage.name
output url string = 'https://${empty(customDomain) ? site.properties.defaultHostname : customDomain}'
output ciClientId string = ciIdentity.properties.clientId
