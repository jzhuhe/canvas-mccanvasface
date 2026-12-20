param(
    [ValidateSet('save', 'read', 'forget', 'exists', 'test')] [string] $Operation,
    [ValidateSet('Studio claude', 'Studio openrouter', 'Studio test')] [string] $Target
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class StudioCredentials {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Credential {
        public uint Flags, Type;
        public string TargetName, Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist, AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias, UserName;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CredRead(string target, uint type, uint flags, out IntPtr result);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CredWrite(ref Credential item, uint flags);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CredDelete(string target, uint type, uint flags);
    [DllImport("advapi32.dll")]
    static extern void CredFree(IntPtr pointer);

    public static void Run(string operation, string target) {
        const uint generic = 1, localMachine = 2;
        const int notFound = 1168;
        if (operation == "save") {
            string secret = Console.In.ReadToEnd();
            var item = new Credential {
                TargetName = target, UserName = "Studio", Type = generic, Persist = localMachine,
                CredentialBlobSize = (uint)Encoding.Unicode.GetByteCount(secret),
                CredentialBlob = Marshal.StringToCoTaskMemUni(secret)
            };
            try {
                if (!CredWrite(ref item, 0)) throw new Exception();
            } finally { Marshal.ZeroFreeCoTaskMemUnicode(item.CredentialBlob); }
        } else if (operation == "forget") {
            if (!CredDelete(target, generic, 0) && Marshal.GetLastWin32Error() != notFound)
                throw new Exception();
        } else {
            IntPtr pointer;
            if (!CredRead(target, generic, 0, out pointer)) {
                if (Marshal.GetLastWin32Error() == notFound) return;
                throw new Exception();
            }
            try {
                if (operation == "exists") { Console.Write("yes"); return; }
                var item = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
                Console.Write(Marshal.PtrToStringUni(item.CredentialBlob, (int)item.CredentialBlobSize / 2));
            } finally { CredFree(pointer); }
        }
    }
}
'@
if ($Operation -ne 'test') {
    [StudioCredentials]::Run($Operation, $Target)
    return
}
if ($Target -cne 'Studio test' -or $env:STUDIO_AI_FAKE -ne '1') { throw 'Invalid test settings.' }
$originalIn = [Console]::In
$originalOut = [Console]::Out
$captured = [IO.StringWriter]::new()
try {
    [Console]::SetOut($captured)
    [StudioCredentials]::Run('exists', 'Studio test')
    if ($captured.ToString().Length) { throw 'The test entry already exists. It was left alone.' }
    $sample = 'fake-' + [guid]::NewGuid().ToString() + '/+?&=%'
    [Console]::SetIn([IO.StringReader]::new($sample))
    [StudioCredentials]::Run('save', 'Studio test')
    try {
        [StudioCredentials]::Run('read', 'Studio test')
        if ($captured.ToString() -cne $sample) { throw 'The test entry did not match.' }
    } finally {
        [StudioCredentials]::Run('forget', 'Studio test')
    }
    $captured.GetStringBuilder().Clear() | Out-Null
    [StudioCredentials]::Run('exists', 'Studio test')
    if ($captured.ToString().Length) { throw 'The test entry is still present.' }
} finally {
    [Console]::SetOut($originalOut)
    [Console]::SetIn($originalIn)
    $captured.Dispose()
}
