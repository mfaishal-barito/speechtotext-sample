[CmdletBinding()]
param(
    [string]$Subscription,

    [ValidatePattern('^[a-z0-9]{3,24}$')]
    [string]$StorageAccountName = 'diktespeechpoc',

    [switch]$GrantWebUploadRole
)

$ErrorActionPreference = 'Stop'
$resourceGroup = 'poc-manulife-lms'
$appName = 'speechtotext-sample'
$webContainer = '$web'

function Invoke-AzureCli {
    param([string[]]$Arguments)

    az @Arguments --only-show-errors
    if ($LASTEXITCODE -ne 0) {
        throw "Azure CLI failed while running az $($Arguments[0..2] -join ' ')."
    }
}

function Send-WebsiteBlob {
    param([string[]]$Arguments, [datetime]$RetryUntil)

    $ErrorActionPreference = 'Continue'
    while ($true) {
        $output = az @Arguments --only-show-errors 2>&1
        if ($LASTEXITCODE -eq 0) { return }

        $message = ($output | Out-String).Trim()
        if ($message -notmatch 'AuthorizationPermissionMismatch|You do not have the required permissions needed') {
            throw "Azure blob upload failed. $message"
        }
        if ([datetime]::UtcNow -ge $RetryUntil) {
            throw "Azure denied the upload to $StorageAccountName/$webContainer. The signed-in identity needs Storage Blob Data Contributor on this container. Use -GrantWebUploadRole if you can assign roles, or ask an Azure administrator to grant it. Allow up to 10 minutes for a new grant to take effect."
        }

        Write-Host 'Waiting for the Azure Blob upload role to take effect.'
        Start-Sleep -Seconds 15
    }
}

$groupArgs = @('group', 'show', '--name', $resourceGroup, '--output', 'json')
if ($Subscription) { $groupArgs += @('--subscription', $Subscription) }
$group = Invoke-AzureCli $groupArgs | ConvertFrom-Json
$subscriptionId = $group.id.Split('/')[2]

Push-Location (Join-Path $PSScriptRoot '..')
try {
    $npmCommand = if ($env:OS -eq 'Windows_NT') { 'npm.cmd' } else { 'npm' }
    & $npmCommand run build
    if ($LASTEXITCODE -ne 0) { throw 'Angular build failed.' }

    $browserDir = (Resolve-Path -LiteralPath "dist/$appName/browser").Path
    $indexPath = Join-Path $browserDir 'index.html'
    if (-not (Test-Path -LiteralPath $indexPath -PathType Leaf)) { throw 'Angular build has no index.html.' }

    $account = Invoke-AzureCli @(
        'storage', 'account', 'list', '--resource-group', $resourceGroup,
        '--subscription', $subscriptionId, '--query', "[?name=='$StorageAccountName'] | [0]", '--output', 'json'
    ) | ConvertFrom-Json

    if ($account) {
        if ($account.tags.app -ne $appName) {
            throw "The storage account $StorageAccountName belongs to another workload. Use a new name."
        }
        if ($account.allowSharedKeyAccess -ne $false) {
            Invoke-AzureCli @(
                'storage', 'account', 'update', '--resource-group', $resourceGroup, '--subscription', $subscriptionId,
                '--name', $StorageAccountName, '--allow-shared-key-access', 'false', '--output', 'none'
            )
        }
    } else {
        $availability = Invoke-AzureCli @(
            'storage', 'account', 'check-name', '--name', $StorageAccountName,
            '--subscription', $subscriptionId, '--output', 'json'
        ) | ConvertFrom-Json
        if (-not $availability.nameAvailable) {
            throw "The storage account name $StorageAccountName is unavailable. Pass a unique -StorageAccountName."
        }

        Invoke-AzureCli @(
            'storage', 'account', 'create', '--resource-group', $resourceGroup, '--subscription', $subscriptionId,
            '--name', $StorageAccountName, '--location', $group.location, '--kind', 'StorageV2', '--sku', 'Standard_LRS',
            '--https-only', 'true', '--min-tls-version', 'TLS1_2', '--allow-blob-public-access', 'false',
            '--allow-shared-key-access', 'false', '--tags', "app=$appName", '--output', 'none'
        )
    }

    Invoke-AzureCli @(
        'storage', 'account', 'blob-service-properties', 'update', '--resource-group', $resourceGroup,
        '--subscription', $subscriptionId, '--account-name', $StorageAccountName,
        '--enable-static-website', 'true', '--index-document', 'index.html', '--output', 'none'
    )

    $retryUntil = [datetime]::UtcNow
    if ($GrantWebUploadRole) {
        $principalId = (Invoke-AzureCli @(
            'ad', 'signed-in-user', 'show', '--subscription', $subscriptionId, '--query', 'id', '--output', 'tsv'
        ) | Out-String).Trim()
        if (-not $principalId) { throw 'Azure did not return the object ID of the signed-in user.' }
        $scope = "$($group.id)/providers/Microsoft.Storage/storageAccounts/$StorageAccountName/blobServices/default/containers/$webContainer"

        Invoke-AzureCli @(
            'role', 'assignment', 'create', '--subscription', $subscriptionId, '--scope', $scope,
            '--assignee-object-id', $principalId, '--assignee-principal-type', 'User',
            '--role', 'Storage Blob Data Contributor', '--output', 'none'
        )
        $retryUntil = [datetime]::UtcNow.AddMinutes(10)
    }

    $uploadArgs = @(
        'storage', 'blob', 'upload', '--account-name', $StorageAccountName, '--subscription', $subscriptionId,
        '--container-name', $webContainer, '--auth-mode', 'login', '--overwrite', 'true', '--output', 'none'
    )
    $assets = Get-ChildItem -LiteralPath $browserDir -File -Recurse | Where-Object { $_.FullName -ne $indexPath }
    foreach ($asset in $assets) {
        $blobName = $asset.FullName.Substring($browserDir.Length + 1).Replace('\', '/')
        Send-WebsiteBlob ($uploadArgs + @('--name', $blobName, '--file', $asset.FullName)) $retryUntil
    }
    Send-WebsiteBlob ($uploadArgs + @(
        '--name', 'index.html', '--file', $indexPath, '--content-type', 'text/html', '--content-cache-control', 'no-cache'
    )) $retryUntil

    Invoke-AzureCli @(
        'storage', 'account', 'show', '--resource-group', $resourceGroup, '--subscription', $subscriptionId,
        '--name', $StorageAccountName, '--query', 'primaryEndpoints.web', '--output', 'tsv'
    )
} finally {
    Pop-Location
}
