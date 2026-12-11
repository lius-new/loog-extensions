# Chinese (Simplified) Language Pack

Shows Loog's menus, settings, command palette and messages in Simplified Chinese.

## Use it

1. Install this extension from the Extensions page.
2. Loog offers to switch when the extension is installed. Choose **Switch**.

You can also run **Select Display Language** from the command palette
(**Ctrl+Shift+P**) and choose **简体中文**, or set `"ui_language": "zh-CN"` in
`settings.json`. Choose **English** in the same list to go back. Uninstalling or
disabling the extension also returns Loog to English.

## What is translated

The title bar, menus, command palette (command names, groups and descriptions),
Settings, Extensions page, search, find bar, notifications and the status bar.
Text that is not translated yet appears in English. File contents, language
server messages and the names of extensions are never changed.

## Fix a translation

The text is in `locales/zh-CN.json`: each key is the English text Loog shows and
each value is its Chinese replacement. `{name}`-style parts are filled in by Loog
and must be kept as written.
