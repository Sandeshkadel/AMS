# AMS UX System v2

This document defines the frontend interaction and visual rules for the attendance management product. It is intentionally conservative: clarity, density, and operational confidence are more important than decorative effects.

## Product hierarchy

Visible primary navigation:

1. Dashboard
2. Employees
3. Departments
4. Records
5. Devices
6. Settings

Punctuality, Monthly Summary, Holidays, and Leave routes remain available in code but are intentionally not primary navigation until their final product placement is decided.

## Page hierarchy

Every page should follow this order:

1. PageHeader — title, short purpose, primary action
2. Optional contextual status/alert
3. Optional KPI row
4. Filter/toolbar
5. Primary content surface
6. Secondary details/drawer/modal

Pages must not create a second page-level title inside the global topbar.

## Layout

- Desktop sidebar width: 256px.
- Content max width: 1480px.
- Page horizontal padding: 16px mobile, 24px tablet, 32px desktop.
- Default vertical rhythm between major sections: 24px.
- Card radius: 14–16px.
- Avoid nested cards unless the inner surface has a distinct interaction purpose.
- Prefer borders and spacing over large shadows.

## Density

This is an administrative product. Default density is compact-comfortable:
- controls: approximately 40px high
- table rows: keep the existing project table styles until each table is redesigned in its own phase
- card padding: 16–20px
- labels: sentence case where possible; do not overuse uppercase

## Motion

Motion must communicate state, not decorate the screen.

Allowed:
- short route fade/translate
- modal enter/exit
- loading indicators
- status transitions

Avoid:
- rotating icons on hover
- cards jumping several pixels
- perpetual pulsing unless it communicates a live connection
- motion on dense data tables

Respect `prefers-reduced-motion`.

## Forms

- One visible label per field.
- Helper text only when it prevents errors.
- Validation message appears directly below its field.
- Destructive/corrective attendance actions must explain impact before confirmation.
- Primary action appears once per form.
- Save/cancel order is consistent.

## Feedback

Use:
- inline field error for validation
- Alert for page/section errors or warnings
- toast system in a later phase for transient success
- explicit sync/connection state for device operations

Never rely on color alone to communicate an important state.

## Responsive behavior

Mobile:
- sidebar becomes a drawer
- actions may wrap below titles
- filter toolbars stack
- dense tables keep horizontal scroll until a dedicated mobile representation is designed
- no shrinking text below readable size

Desktop:
- sidebar remains fixed
- topbar remains sticky
- content never starts under the sidebar

## Tables

Global table styles are frozen during foundation work.

The current Records table styling is explicitly preserved. Each table will be redesigned only in its page-specific phase, starting with Employees and later Records/Devices.

## Accessibility

- all icon-only buttons require accessible labels
- modal focus remains trapped and restored
- visible focus ring must remain available
- form labels must be programmatically associated
- controls must remain keyboard-operable


## Secondary feature placement

Primary navigation stays limited to Dashboard, Employees, Departments, Records, Devices, and Settings.

Secondary routes remain registered but are intentionally placed in context:

- Holidays → Settings / Work Schedule / Holiday calendar
- Punctuality → Records / Related analysis
- Monthly Summary → Records / Related analysis
- Leave & Sandwich review → Records / Related analysis and Settings / Leave & Sandwich

These routes are not primary destinations because they support a larger workflow rather than representing a daily top-level workspace.

## Feedback system

Use the global toast system for transient completion feedback such as:
- create/update/delete success
- export completion
- connect/disconnect confirmation
- successful device log pulls
- settings saved/discarded

Keep feedback inline when the user must act on it:
- form validation and API errors
- partial device synchronization failures
- connection-test results
- persistent warnings and business-rule problems

Do not use browser `alert()` dialogs.


## Device management exception

Biometric device management is an operational workflow where discoverability is more important than reducing visible controls.

Keep the primary per-device actions directly visible:
- Connect / Disconnect
- Pull Logs / Re-sync
- Test
- Manage Users
- Edit
- Delete

Do not replace these with a generic `Manage` entry point unless the user explicitly requests that interaction model.


## Unified operational workspaces

For high-frequency operational pages, prefer one coherent workspace over multiple stacked cards that represent the same task.

Records:
- keep view, period, filters, export, and secondary analysis controls together
- use one summary strip rather than separate KPI cards when the metrics only describe the current table
- keep the established attendance table styling as the primary visual anchor

Devices:
- keep device selection separate from the selected-device workspace
- keep primary device actions directly visible in the selected-device command bar
- use aligned Overview / Users & Mappings / Activity sections inside that workspace
- do not place device panels inside the page-header action area
- preserve Pull Logs/Test/connection actions as directly discoverable operations


## Accessibility and loading

- provide a keyboard-visible Skip to main content link
- closed mobile navigation must not remain keyboard-focusable or exposed to assistive technology
- keep the desktop navigation available even when the mobile drawer state is closed
- every standalone checkbox needs an accessible name; wrapping labels are acceptable
- retain modal focus trapping/restoration and visible keyboard focus styles
- route-level loading must use an accessible status/loading state

## Performance

- page routes are code-split with `React.lazy`
- keep the application shell eager
- do not silence bundle warnings by raising warning thresholds unless there is a documented reason
- if a lazy page chunk remains too large, split its heaviest feature/dependency rather than moving it back into the main bundle
