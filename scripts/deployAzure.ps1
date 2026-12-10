<#
.SYNOPSIS
  Deploys NickTV's Azure infrastructure (infra/main.bicep), re-applies its secrets, and
  refreshes the GitHub secrets/variables CI needs to deploy code to it.
  Code itself deploys through GitHub Actions on push to main (never build prod locally:
  CRA would bake .env.local into the public bundle).
  The resource group rg-nicktv-prod must already exist (the root deployment in
  ../deployment creates it); this script refuses to run otherwise.

  Secrets come from the local SecretStore vault 'LeisureLabs':
    NickTvDiscordClientId, NickTvDiscordClientSecret

.EXAMPLE
  ./scripts/deployAzure.ps1             # infra + secrets + GitHub config
  ./scripts/deployAzure.ps1 -SkipBicep  # root already deployed the Bicep; do the rest
#>
param(
  [switch]$SkipBicep,
  [switch]$SkipCode,   # Accepted for a uniform interface; code deploys through CI anyway.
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
  $site = $out.staticSiteName.value

  # Bicep replaces the Function App's settings wholesale, so re-apply the secrets every time.
  Write-Host '==> Applying Discord settings from the SecretStore vault' -ForegroundColor Cyan
  $id = Get-Secret -Vault $Vault -Name NickTvDiscordClientId -AsPlainText
  $secret = Get-Secret -Vault $Vault -Name NickTvDiscordClientSecret -AsPlainText
  az functionapp config appsettings set --resource-group $rg --name $func -o none `
    --settings "DISCORD_CLIENT_ID=$id" "DISCORD_CLIENT_SECRET=$secret"

  # Values are piped to gh (stdin) so they never appear on a command line.
  Write-Host "==> Refreshing GitHub secrets on $Repo" -ForegroundColor Cyan
  $env:GH_TOKEN = gh auth token --user $GitHubUser
  try {
    az staticwebapp secrets list --name $site --resource-group $rg --query properties.apiKey -o tsv |
      gh secret set AZURE_STATIC_WEB_APPS_API_TOKEN --repo $Repo
    az functionapp deployment list-publishing-profiles --resource-group $rg --name $func --xml |
      gh secret set AZURE_FUNCTIONAPP_PUBLISH_PROFILE --repo $Repo
    "https://$($out.functionAppHostname.value)/api" | gh secret set REACT_APP_API_BASE --repo $Repo
    gh variable set FUNCTION_APP_NAME --body $func --repo $Repo
  } finally {
    Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue
  }

  Write-Host "==> NickTV infra ready. Code deploys via GitHub Actions on push to main." -ForegroundColor Green
} finally {
  Pop-Location
}
