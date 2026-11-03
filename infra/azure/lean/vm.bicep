// Optional: one small VM for the companion services (OCR and the Office viewer: Caddy, Collabora, the WOPI host and ez-ocr
// in Docker). It can be stopped outside test hours: a stopped VM costs only its disk and its IP.
// This module provisions the machine, Docker, the firewall and a nightly auto-shutdown. The services themselves are
// deployed onto it afterwards (infra/vm, planned).
targetScope = 'resourceGroup'

param prefix string
param environment string
param location string
param vmSku string
param adminUsername string
param sshPublicKey string
@description('Public IPs allowed to SSH in. Empty means no SSH rule at all (the machine cannot be administered).')
param adminSourceIps array
@description('The web app outbound addresses (az webapp show ... possibleOutboundIpAddresses). Only these may reach the OCR port. Empty means no OCR rule yet.')
param webAppOutboundIps array
@description('false keeps the VM running all day (the shared production VM). true stops it every evening.')
param autoShutdown bool
param shutdownTime string
param shutdownTimeZone string
param tags object

var name = '${prefix}-${environment}-vm'

resource nsg 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: '${name}-nsg'
  location: location
  tags: tags
  properties: {
    securityRules: concat([
      {
        // Browsers open the Office viewer over HTTPS. Port 80 is for the certificate (Let's Encrypt) and the redirect.
        name: 'allow-https-http'
        properties: {
          priority: 100
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefix: 'Internet'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRanges: [ '80', '443' ]
        }
      }
    ], empty(webAppOutboundIps) ? [] : [
      {
        // OCR is not for browsers: only the web app may call it (and it also needs an API key).
        name: 'allow-ocr-from-web-app'
        properties: {
          priority: 110
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefixes: webAppOutboundIps
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '8443'
        }
      }
    ], empty(adminSourceIps) ? [] : [
      {
        name: 'allow-ssh-admin'
        properties: {
          priority: 120
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefixes: adminSourceIps
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '22'
        }
      }
    ])
  }
}

// A VM needs a virtual network; it costs nothing.
resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: '${name}-vnet'
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: [ '10.20.0.0/24' ] }
    subnets: [
      {
        name: 'default'
        properties: {
          addressPrefix: '10.20.0.0/26'
          networkSecurityGroup: { id: nsg.id }
        }
      }
    ]
  }
}

// Standard public IPs are always static (about $3.65 a month, billed even while the VM is stopped). The DNS name keeps
// the address stable for browsers and for Caddy's certificate.
resource ip 'Microsoft.Network/publicIPAddresses@2024-05-01' = {
  name: '${name}-ip'
  location: location
  sku: { name: 'Standard' }
  tags: tags
  properties: {
    publicIPAllocationMethod: 'Static'
    dnsSettings: { domainNameLabel: name }
  }
}

resource nic 'Microsoft.Network/networkInterfaces@2024-05-01' = {
  name: '${name}-nic'
  location: location
  tags: tags
  properties: {
    ipConfigurations: [
      {
        name: 'ipconfig1'
        properties: {
          subnet: { id: vnet.properties.subnets[0].id }
          privateIPAllocationMethod: 'Dynamic'
          publicIPAddress: { id: ip.id }
        }
      }
    ]
  }
}

var cloudInit = '''
#cloud-config
package_update: true
packages:
  - ca-certificates
  - curl
  - unattended-upgrades
runcmd:
  - curl -fsSL https://get.docker.com | sh
  - usermod -aG docker ezofis
  - mkdir -p /opt/ezofis
  - chown ezofis:ezofis /opt/ezofis
'''

resource vm 'Microsoft.Compute/virtualMachines@2024-07-01' = {
  name: name
  location: location
  tags: tags
  properties: {
    hardwareProfile: { vmSize: vmSku }
    osProfile: {
      computerName: name
      adminUsername: adminUsername
      customData: base64(cloudInit)
      linuxConfiguration: {
        disablePasswordAuthentication: true
        ssh: {
          publicKeys: [
            {
              path: '/home/${adminUsername}/.ssh/authorized_keys'
              keyData: sshPublicKey
            }
          ]
        }
      }
    }
    storageProfile: {
      imageReference: {
        publisher: 'Canonical'
        offer: 'ubuntu-24_04-lts'
        sku: 'server'
        version: 'latest'
      }
      osDisk: {
        createOption: 'FromImage'
        diskSizeGB: 64
        managedDisk: { storageAccountType: 'StandardSSD_LRS' }
      }
    }
    networkProfile: {
      networkInterfaces: [ { id: nic.id } ]
    }
  }
}

// Stops the VM every evening so it costs only the disk and the IP until someone starts it again.
resource shutdown 'Microsoft.DevTestLab/schedules@2018-09-15' = if (autoShutdown) {
  name: 'shutdown-computevm-${vm.name}'
  location: location
  tags: tags
  properties: {
    status: 'Enabled'
    taskType: 'ComputeVmShutdownTask'
    dailyRecurrence: { time: shutdownTime }
    timeZoneId: shutdownTimeZone
    notificationSettings: { status: 'Disabled' }
    targetResourceId: vm.id
  }
}

output vmName string = vm.name
output vmHost string = ip.properties.dnsSettings.fqdn
output vmPublicIp string = ip.properties.ipAddress
