<#
.SYNOPSIS
  Deploys NickTV's Azure infrastructure (infra/main.bicep), re-applies its secrets, and
  sets the GitHub values CI signs in with.
  Code deploys only through GitHub Actions (.github/workflows/deploy.yml) on push to main.
  There is no local code deploy: CRA would bake .env.local into the public bundle.
  The resource group rg-nicktv-prod must already exist (the root deployment in
  ../deployment creates it); this script refuses to run otherwise.

  Secrets come from the local SecretStore vault 'LeisureLabs':
    NickTvDiscordClientId, NickTvDiscordClientSecret

.EXAMPLE
  ./scripts/deployAzure.ps1             # infra + secrets + GitHub values
  ./scripts/deployAzure.ps1 -SkipBicep  # root already deployed the Bicep; do the rest
#>
param(
  [switch]$SkipBicep,
  [string]$Subscription = 'Leisure_Labs',
  [string]$Repo = 'ActuallyAJL/NickTV',
  [string]$GitHubUser = 'ActuallyAJL',
  [string]$Vault = 'LeisureLabs'
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$rg = 'rg-nicktv-prod'
$deployment = 'nicktv-infra-prod'   # Same name the root deployment uses for this module.

Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  az account set --subscription $Subscription
  az account get-access-token --query expiresOn -o tsv *> $null
  if ($LASTEXITCODE -ne 0) {
    throw "Azure CLI sign-in is missing or expired. Run 'az login', then re-run."
  }
  if ((az group exists --name $rg) -ne 'true') {
    throw "Resource group $rg doesn't exist. Run ../deployment/deployAzure.ps1 first."
  }

  if (-not $SkipBicep) {
    Write-Host '==> Deploying infrastructure (infra/main.bicep)' -ForegroundColor Cyan
    az deployment group create --resource-group $rg --name $deployment `
      --template-file infra/main.bicep -o none
  }
  $out = az deployment group show --resource-group $rg --name $deployment `
    --query properties.outputs -o json | ConvertFrom-Json
  $func = $out.functionAppName.value

  # Bicep replaces the Function App's settings wholesale, so re-apply the secrets every time.
  Write-Host '==> Applying Discord settings from the SecretStore vault' -ForegroundColor Cyan
  $id = Get-Secret -Vault $Vault -Name NickTvDiscordClientId -AsPlainText
  $secret = Get-Secret -Vault $Vault -Name NickTvDiscordClientSecret -AsPlainText
  az functionapp config appsettings set --resource-group $rg --name $func -o none `
    --settings "DISCORD_CLIENT_ID=$id" "DISCORD_CLIENT_SECRET=$secret"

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

  Write-Host "==> NickTV infra ready. Code deploys via GitHub Actions on push to main." -ForegroundColor Green
} finally {
  Pop-Location
}
