$ErrorActionPreference="Stop"
node --check bootstrap.js
if($LASTEXITCODE){throw 'bootstrap.js failed syntax check'}
$zipPath=Join-Path $PWD "PasteLayer.xpi"
$stream=[IO.File]::Create($zipPath)
try{
$archive=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create)
try{
foreach($name in 'manifest.json','bootstrap.js','pdf-lib.min.js','LICENSE.md'){
[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,(Join-Path $PWD $name),$name)|Out-Null
}
}finally{$archive.Dispose()}
}finally{$stream.Dispose()}
