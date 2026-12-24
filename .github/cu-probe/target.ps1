param($dir)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object Windows.Forms.Form
$form.Text = 'cu-probe'; $form.Width = 800; $form.Height = 600; $form.TopMost = $true
$box = New-Object Windows.Forms.RichTextBox
$box.Dock = 'Fill'; $box.AcceptsTab = $true
$form.Controls.Add($box)
$data = New-Object Windows.Forms.DataObject
$data.SetText('previous clipboard')
$data.SetImage((New-Object Drawing.Bitmap 4, 3))
[Windows.Forms.Clipboard]::SetDataObject($data, $true)
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 200
$timer.Add_Tick({
  if (Test-Path "$dir\clear") { $box.Clear(); Remove-Item "$dir\clear" }
  if (Test-Path "$dir\report") {
    Remove-Item "$dir\report"
    $image = [Windows.Forms.Clipboard]::GetImage()
    @{ text = $box.Text; clipboard = [Windows.Forms.Clipboard]::GetText(); image = "$($image.Width)x$($image.Height)" } |
      ConvertTo-Json | Set-Content -Encoding utf8 "$dir\result.json"
  }
})
$form.Add_Shown({ $form.Activate(); $box.Focus(); $timer.Start() })
[Windows.Forms.Application]::Run($form)
