; VeloTrace desktop installer (Inno Setup 6). Built by desktop/build.py, which passes AppVersion, AppDir (the
; @electron/packager output folder), IconFile and OutputDir.
; Per-user install without admin rights. User data lives in %LOCALAPPDATA%\VeloTrace and is kept on uninstall.

#ifndef AppVersion
  #error AppVersion is required
#endif

[Setup]
AppId={{6C1C6A52-2E3C-4C38-9E0B-7A1B6E1F2D10}
AppName=VeloTrace
AppVersion={#AppVersion}
AppPublisher=VeloTrace
DefaultDirName={localappdata}\Programs\VeloTrace
DefaultGroupName=VeloTrace
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir={#OutputDir}
OutputBaseFilename=VeloTrace-{#AppVersion}-windows-x64-setup
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\VeloTrace.exe
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
LicenseFile={#AppDir}\resources\velotrace\app\LICENSE
CloseApplications=yes

[Languages]
; Inno Setup ships no official Simplified Chinese messages file, so the wizard is in English.
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "autostart"; Description: "Start VeloTrace when I sign in to Windows"; Flags: unchecked

[Files]
Source: "{#AppDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\VeloTrace"; Filename: "{app}\VeloTrace.exe"; WorkingDir: "{app}"
Name: "{autodesktop}\VeloTrace"; Filename: "{app}\VeloTrace.exe"; WorkingDir: "{app}"; Tasks: desktopicon
Name: "{userstartup}\VeloTrace"; Filename: "{app}\VeloTrace.exe"; WorkingDir: "{app}"; Tasks: autostart

[Registry]
; The velotrace:// app link scheme (see docs/integrate/velocut-bridge.md); Windows passes the link as an argument.
Root: HKCU; Subkey: "Software\Classes\velotrace"; ValueType: string; ValueName: ""; ValueData: "URL:VeloTrace Protocol"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\velotrace"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\velotrace\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: """{app}\VeloTrace.exe"",0"
Root: HKCU; Subkey: "Software\Classes\velotrace\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\VeloTrace.exe"" ""%1"""

[Run]
Filename: "{app}\VeloTrace.exe"; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,VeloTrace}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\resources"
