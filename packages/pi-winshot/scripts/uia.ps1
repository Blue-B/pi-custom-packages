<#
  pi-winshot uia.ps1 - UI Automation text tree + ref actions (no pixels, no mouse, no focus change)
    -Op tree  -Title "<substring>" [-MaxNodes N] [-Rects] [-Filter text]   compact element tree with refs (e1, e2, ...)
    -Op wait  -Title "<substring>" -Filter text [-Gone] [-TimeoutMs N]     poll until an element line matches (or none does)
    -Op act   -Ref eN -Action click|type|check|uncheck|select|expand|collapse|scroll|focus [-Value "..."] [-AllowForeground]
  Refs from the last tree/wait call are cached in %TEMP%\pi-winshot-uia.txt as UIA RuntimeIds.
  The engine (WinShotUia.cs) is compiled once into %LOCALAPPDATA%\pi-winshot and reused.
#>
[CmdletBinding()]
param(
  [ValidateSet('tree','wait','act')]
  [string]$Op = 'tree',
  [string]$Title = "",
  [int]$MaxNodes = 300,
  [switch]$Rects,
  [string]$Filter = "",
  [switch]$Gone,
  [int]$TimeoutMs = 10000,
  [string]$Ref = "",
  [ValidateSet('click','type','check','uncheck','select','expand','collapse','scroll','focus')]
  [string]$Action = 'click',
  [string]$Value = "",
  [switch]$AllowForeground
)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\lib.ps1"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$cachePath = Join-Path $env:TEMP 'pi-winshot-uia.txt'

function Import-UiaEngine {
  $dir = Join-Path $env:LOCALAPPDATA 'pi-winshot'
  $src = Join-Path $PSScriptRoot 'WinShotUia.cs'
  $interop = Join-Path $dir 'Interop.UIAutomationClient.dll'
  $dll = Join-Path $dir ("WinShotUia-{0}.dll" -f (Get-FileHash $src -Algorithm SHA256).Hash.Substring(0, 12))
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  if (-not (Test-Path $interop)) {
    # Windows ships the UIA type library inside UIAutomationCore.dll; import it once instead of bundling an interop DLL.
    Add-Type @'
using System; using System.Reflection; using System.Runtime.InteropServices;
public class WinShotTlbSink : ITypeLibImporterNotifySink { public void ReportEvent(ImporterEventKind k, int c, string m) {} public Assembly ResolveRef(object t) { return null; } }
public static class WinShotTlb {
  [DllImport("oleaut32.dll", CharSet = CharSet.Unicode, PreserveSig = false)] static extern void LoadTypeLibEx(string f, int kind, [MarshalAs(UnmanagedType.Interface)] out object tl);
  public static void Import(string path) {
    object tl; LoadTypeLibEx(Environment.SystemDirectory + "\\UIAutomationCore.dll", 2, out tl);
    new TypeLibConverter().ConvertTypeLibToAssembly(tl, path, TypeLibImporterFlags.None, new WinShotTlbSink(), null, null, "Interop.UIAutomationClient", null).Save(System.IO.Path.GetFileName(path));
  }
}
'@
    [WinShotTlb]::Import($interop)
  }
  Add-Type -Path $interop
  if (-not (Test-Path $dll)) {
    Add-Type -Path $src -ReferencedAssemblies $interop -OutputAssembly $dll -OutputType Library
    # Builds of older script versions; one still loaded by another call just stays until next time.
    Get-ChildItem $dir -Filter 'WinShotUia-*.dll' | Where-Object { $_.FullName -ne $dll } | Remove-Item -ErrorAction SilentlyContinue
  }
  Add-Type -Path $dll
}

function Find-Window {
  if (-not $Title) { throw "$Op requires -Title" }
  $match = Get-WindowList | Where-Object { $_.Title -like "*$Title*" } | Select-Object -First 1
  if (-not $match) { throw "no visible window matches: $Title" }
  $match
}

Import-UiaEngine
# Surface the engine's own message instead of PowerShell's "Exception calling ..." wrapper.
trap [System.Management.Automation.MethodInvocationException] { throw $_.Exception.InnerException.Message }
switch ($Op) {
  'tree' {
    $w = Find-Window
    [WinShotUia]::Tree($w.Handle.ToInt64(), $w.Title, $MaxNodes, [bool]$Rects, $Filter, $cachePath)
  }
  'wait' {
    if (-not $Filter) { throw "wait requires -Filter" }
    $w = Find-Window
    [WinShotUia]::Wait($w.Handle.ToInt64(), $w.Title, $Filter, [bool]$Gone, $TimeoutMs, $MaxNodes, $cachePath)
  }
  'act' {
    if (-not $Ref) { throw "act requires -Ref" }
    [WinShotUia]::Act($cachePath, $Ref, $Action, $Value, [bool]$AllowForeground)
  }
}
