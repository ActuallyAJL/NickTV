<#
.SYNOPSIS
  Deploys NickTV's Azure infrastructure (infra/main.bicep), its app settings, and the GitHub
  values CI signs in with.
  Code deploys only through GitHub Actions (.github/workflows/deploy.yml) on push to main.

  Runs on its own, or from the root deployment (../deployment/deployAzure.ps1). On its own it
  creates the resource group if needed, but the shared DNS zone (rg-shared-prod) must exist.

  The Plex server comes from the local SecretStore vault 'LeisureLabs':
    NickTvPlexServerId, NickTvPlexOwnerId   who gets in (npm run plex-ids prints both)
    NickTvAdmins (optional)                  Plex account IDs, comma-separated, who may edit the
                                             schedule besides the server's owner; -Admins wins
  Its address isn't a setting: each sign-in asks Plex for it, so it needs Remote Access on.

.EXAMPLE
  ./scripts/deployAzure.ps1             # everything
  ./scripts/deployAzure.ps1 -SkipBicep  # root already deployed the Bicep; do the rest
  ./scripts/deployAzure.ps1 -SkipBicep -Admins 1234,5678   # and set who else is an admin
  ./scripts/deployAzure.ps1 -SkipBicep -MarathonChance 2 -MarathonMovies 4
      # a movie in a series starts a marathon 2% of the time, aiming for 4 movies (defaults 1 and 3)
#>
param(
  [switch]$SkipBicep,
  [string]$Subscription = 'Leisure_Labs',
  [string]$Location = 'eastus2',
  [string]$Repo = 'ActuallyAJL/NickTV',
  [string]$GitHubUser = 'ActuallyAJL',
  [string]$Vault = 'LeisureLabs',
  [string]$Admins,  # Without it (or NickTvAdmins in the vault), ADMINS is left as it is.
  [string]$MarathonChance,  # MARATHON_CHANCE, a percentage; left as it is without it.
  [string]$MarathonMovies   # MARATHON_MOVIES; left as it is without it.
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$rg = 'rg-nicktv-prod'
$deployment = 'nicktv-infra-prod'   # Same name the root deployment uses for this module.

Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  # Read first, so a missing value stops the script before it changes anything.
  $plex = @{
    PLEX_SERVER_ID = Get-Secret -Vault $Vault -Name NickTvPlexServerId -AsPlainText
    PLEX_OWNER_ID  = Get-Secret -Vault $Vault -Name NickTvPlexOwnerId -AsPlainText
  }
  if (-not $Admins) {
    try { $Admins = Get-Secret -Vault $Vault -Name NickTvAdmins -AsPlainText -ErrorAction Stop } catch { }
  }

  az account set --subscription $Subscription
  az account get-access-token --query expiresOn -o tsv *> $null
  if ($LASTEXITCODE -ne 0) {
    throw "Azure CLI sign-in is missing or expired. Run 'az login', then re-run."
  }

  if (-not $SkipBicep) {
    if ((az group exists --name $rg) -ne 'true') {
      Write-Host "==> Creating resource group $rg" -ForegroundColor Cyan
      az group create --name $rg --location $Location -o none
    }
    Write-Host '==> Deploying infrastructure (infra/main.bicep)' -ForegroundColor Cyan
    az deployment group create --resource-group $rg --name $deployment `
      --template-file infra/main.bicep -o none
  }
  $out = az deployment group show --resource-group $rg --name $deployment `
    --query properties.outputs -o json | ConvertFrom-Json
  $site = $out.staticSiteName.value

  # Settings are never printed or written to disk. SESSION_SECRET signs the session cookies; it
  # is created once, because replacing it signs everyone out.
  Write-Host '==> Applying app settings' -ForegroundColor Cyan
  $current = (az staticwebapp appsettings list --name $site --resource-group $rg -o json | ConvertFrom-Json).properties
  $settings = @($plex.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
  $settings += "SITE_URL=$($out.url.value)"
  $storage = az storage account show-connection-string --name $out.storageAccountName.value `
    --resource-group $rg --query connectionString -o tsv
  $settings += "TABLE_STORAGE=$storage"
  if ($Admins) { $settings += "ADMINS=$($Admins -replace '\s', '')" }
  if ($MarathonChance) { $settings += "MARATHON_CHANCE=$MarathonChance" }
  if ($MarathonMovies) { $settings += "MARATHON_MOVIES=$MarathonMovies" }
  if (-not $current.SESSION_SECRET) {
    $settings += "SESSION_SECRET=$([Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)))"
  }
  az staticwebapp appsettings set --name $site --resource-group $rg --setting-names @settings -o none

  # Left from Discord sign-in, and from when the Plex address was a setting.
  $stale = @($current.PSObject.Properties.Name | Where-Object { $_ -like 'DISCORD_*' -or $_ -eq 'PLEX_URL' })
  if ($stale) {
    Write-Host "==> Removing old app settings: $($stale -join ', ')" -ForegroundColor Cyan
    az staticwebapp appsettings delete --name $site --resource-group $rg --setting-names @stale -o none
  }

  # CI signs in with OIDC as id-nicktv-github-prod, so GitHub holds only IDs (as secrets,
  # purely to mask them in public logs). Values are piped to gh so they never hit a command line.
  Write-Host "==> Setting GitHub Actions sign-in values on $Repo" -ForegroundColor Cyan
  $env:GH_TOKEN = gh auth token --user $GitHubUser
  try {
    $out.ciClientId.value | gh secret set AZURE_CLIENT_ID --repo $Repo
    az account show --query tenantId -o tsv | gh secret set AZURE_TENANT_ID --repo $Repo
    az account show --query id -o tsv | gh secret set AZURE_SUBSCRIPTION_ID --repo $Repo
  } finally {
    Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue
  }

  Write-Host "==> NickTV: $($out.url.value) (code deploys from GitHub Actions on push to main)" -ForegroundColor Green
} finally {
  Pop-Location
}
