; VeloTrace desktop installer (Inno Setup 6). Built by desktop/build.py, which passes AppVersion, StageDir and OutputDir.
; Per-user install without admin rights. User data lives in %LOCALAPPDATA%\VeloTrace and is kept on uninstall.

#ifndef AppVersion
  #error AppVersion is required
#endif

[Setup]
AppId={{6C1C6A52-2E3C-4C38-9E0B-7A1B6E1F2D10}
AppName=VeloTrace 骑迹
AppVersion={#AppVersion}
AppPublisher=VeloTrace
DefaultDirName={localappdata}\Programs\VeloTrace
DefaultGroupName=VeloTrace
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir={#OutputDir}
OutputBaseFilename=VeloTrace-{#AppVersion}-windows-x64-setup
SetupIconFile={#StageDir}\velotrace.ico
UninstallDisplayIcon={app}\velotrace.ico
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
LicenseFile={#StageDir}\app\LICENSE
CloseApplications=yes

[Languages]
; Inno Setup ships no official Simplified Chinese messages file, so the wizard is in English.
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "autostart"; Description: "Start VeloTrace when I sign in to Windows"; Flags: unchecked

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\VeloTrace 骑迹"; Filename: "{app}\python\pythonw.exe"; Parameters: "-I ""{app}\app\desktop\launcher.py"""; WorkingDir: "{app}"; IconFilename: "{app}\velotrace.ico"
Name: "{autodesktop}\VeloTrace 骑迹"; Filename: "{app}\python\pythonw.exe"; Parameters: "-I ""{app}\app\desktop\launcher.py"""; WorkingDir: "{app}"; IconFilename: "{app}\velotrace.ico"; Tasks: desktopicon
Name: "{userstartup}\VeloTrace 骑迹"; Filename: "{app}\python\pythonw.exe"; Parameters: "-I ""{app}\app\desktop\launcher.py"" --no-browser"; WorkingDir: "{app}"; IconFilename: "{app}\velotrace.ico"; Tasks: autostart

[Run]
Filename: "{app}\python\pythonw.exe"; Parameters: "-I ""{app}\app\desktop\launcher.py"""; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,VeloTrace 骑迹}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\python"
Type: filesandordirs; Name: "{app}\app"
