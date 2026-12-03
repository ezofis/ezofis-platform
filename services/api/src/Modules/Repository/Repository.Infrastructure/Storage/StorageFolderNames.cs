using SaaSApp.Repository.Infrastructure.Storage.Cloud;

namespace SaaSApp.Repository.Infrastructure.Storage;

/// <summary>Folder names the storage providers create, for screens that show where files will go.</summary>
public static class StorageFolderNames
{
    /// <summary>The root folder every provider puts in front of the tenant folder (<c>EZOFIS</c>).</summary>
    public const string Root = "EZOFIS";

    /// <summary>The tenant's own folder under <see cref="Root"/>, exactly as it is created in storage.</summary>
    public static string TenantFolder(string tenantName) => CloudPaths.TenantFolderName(tenantName);
}
