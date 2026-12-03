using SaaSApp.Api.Controllers;
using SaaSApp.Users.Domain.Entities;
using Xunit;

namespace Api.Tests;

/// <summary>Which files are accepted as a profile photo, and how the user keeps its path.</summary>
public sealed class ProfilePhotoTests
{
    [Fact]
    public void Png_is_detected_from_its_first_bytes()
    {
        byte[] bytes = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00];
        Assert.Equal(("png", "image/png"), ProfilePhotoController.DetectImage(bytes));
    }

    [Fact]
    public void Jpeg_is_detected_from_its_first_bytes()
    {
        byte[] bytes = [0xFF, 0xD8, 0xFF, 0xE0, 0x00];
        Assert.Equal(("jpg", "image/jpeg"), ProfilePhotoController.DetectImage(bytes));
    }

    [Theory]
    [InlineData(new byte[] { 0x47, 0x49, 0x46, 0x38 })] // GIF
    [InlineData(new byte[] { 0x3C, 0x73, 0x76, 0x67 })] // <svg
    [InlineData(new byte[] { 0xFF, 0xD8 })]
    [InlineData(new byte[0])]
    public void Other_files_are_refused(byte[] bytes) =>
        Assert.Null(ProfilePhotoController.DetectImage(bytes));

    [Fact]
    public void SetAvatar_stores_and_clears_the_path()
    {
        var user = User.Create(Guid.NewGuid(), "user@example.com", "Test User", "User");
        user.SetAvatar(" avatars/abc/1.png ");
        Assert.Equal("avatars/abc/1.png", user.AvatarPath);

        user.SetAvatar(null);
        Assert.Null(user.AvatarPath);
    }
}
