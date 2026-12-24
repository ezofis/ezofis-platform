# Form builder: settings inventory

Every setting the current form builder has, taken from `main` at `af3f745a` (24 Dec). The new UI must offer all of them and save them under the same keys. The checklist (`new-ui-settings-checklist.md`) ticks each row off against the new UI.

**How this list was made**
1. Each settings file was read part by part, and every control was noted with the condition that shows it.
2. A key script listed every `settings.general/specific/validation/aiSettings/lookupSettings` key that web code reads, and compared it with the keys the builder screens write. Keys with no control are listed at the end under "Kept but has no control".
3. The list was compared with the design artifact. Settings the artifact lacked were added to it (see "Added to the design on 24 Dec").

**Files.** `QS` = `components/build/components/settings/sections/QuestionSettings.tsx`. The other files are in the same `sections/` folder unless a path is given. A number is the source line of the control.

**Keys.** `g.` = `settings.general`, `s.` = `settings.specific`, `v.` = `settings.validation`, `ai.` = `settings.aiSettings`, `lk.` = `settings.lookupSettings`, `q.` = a top-level property of the question.

## 1. Field types

The field library (`left-sidebar/FieldLibrary.tsx`) offers 37 types: Short Text, Long Text, Email, Number, Phone Number, Single Select, Single Choice, Multiple Choice, Yes/No, Date, File Upload, Multi Select, Full Name, Currency, Rating, Opinion Scale, URL, Time, Date & Time, Divider, Paragraph, Label, Table, Dynamic Table, Text Builder, Contact Template, Address Template, Address, Consent, Country, Password, Signature, Counter, Score, Calculated, Invoice Report, Financial Audit.

Table columns can use 28 types (`TABLE_COLUMN_TYPES`, QS 75): Label, Serial Number, Short Text, Long Text, Number, Currency, Date, Time, Date & Time, Single Select, Multi Select, Single Choice, Multiple Choice, Chips, File Upload, Image Upload, Image, Signature, Rating, Yes/No, Phone Number, Email, URL, Calculated, Address, Counter, Opinion Scale, Score.

## 2. Settings every field has (Field setup)

| Setting | Key | Choices / default | Shown when | Where |
|---|---|---|---|---|
| Field name | `q.label` | text | always (header) | QS 1315, `FieldSettings.tsx` 70 |
| Paragraph text | `s.defaultValue` | text | Paragraph | QS 1327 |
| Field type (convert) | `q.type` | field types | not decorative | QS 1343 |
| Field ID (tooltip) | `q.id` | read only | always | QS 1366 |
| Placeholder text | `g.placeholder` | text | input types | QS 1388 |
| Starting value | `s.customDefaultValue` | text | text-like types | QS 1417 |
| Field width | `g.size` | Full width `col-12`, Half `col-6`, One third `col-4` | not in a table | QS 1429 |
| Name shown on the form | `q.displayLabel` (copied to `g.displayLabel` on save) | text | More options | QS 1477 |
| Hide the field name | `g.hideLabel` | on/off | More options | QS 1489 |
| Instruction under the field | `g.description` | text | More options | QS 1497 |
| Hint on hover | `g.tooltip` | text | More options | QS 1522 |
| Show if answered | `s.showStatusIndicator` | on/off | More options | QS 1540 |
| Can users change this field? | `g.visibility` + `g.readOnly` + `g.hidden` (`helpers/editingRights.ts`) | Editable `NORMAL`, View only `READ_ONLY`, Hidden `HIDDEN` | always | QS 1557 |

## 3. Fill data (how a field gets its value)

| Setting | Key | Choices / default | Shown when | Where |
|---|---|---|---|---|
| How this field is pre-filled | `s.fillValueType` | A fixed value `CUSTOM`, Generated automatically `AUTO_GENERATE`, user email `USER_EMAIL`, user first name `USER_NAME`, user name `LOGIN_NAME`, Current year `CURRENT_YEAR`, From a table `MASTER`, Copy from another field `ASSIGN_PARENT_FIELD`, Request No `REQUEST_NO` | fillable types | QS 902, 1641 |
| Read values from QR | `s.qrValue` | Yes/No | fillable types | QS 931 |
| Field that picks the master row | `s.masterFormParentColumn` | field | From a table | QS 940 |
| Table | `s.masterFormId` | table | From a table | QS 971 |
| Master column to copy | `s.masterFormColumn` | column | From a table | QS 991 |
| Update open requests when the master changes | `s.masterUpdateOpenRequests` | on/off | From a table | QS 1011 |
| QR scan format: Between pairs, Between key and value, Key → Fills rows, Split on, Second part fills | `s.qrScanFormat` | Do not split / Tab / Space / Comma … | QR on | QS 1031–1122 |
| Copy from another field | `s.parentFieldId` | field | Copy from another field | QS 1160 |
| Start with | `s.fillValueType` | the list above | Field options | QS 1627 |
| Text before / after the value (auto-generate) | `s.autoGenerateValue.prefix/suffix` | text; suffix Datetime / Date / Time | Generated automatically | QS 1666, 1684, 3484, 3502 |
| Year type (current year) | `s.yearType` | Calendar / Financial | Current year | QS 1715 |

## 4. Settings by field type

### Short Text
| Setting | Key | Where |
|---|---|---|
| Address autocomplete (split address into other fields) | `s.isAddressField`, `s.addressMatchingFields` | QS 1779–1826 |
| Read values from QR code | `s.qrCodeEnabled` | QS 1849 |
| Content rule | `v.contentRule`: Text, Alpha, Alpha Spaces, Alpha Dash, Alpha Numeric, Email, Web | QS 5137 |
| Min / max length | `v.minimum`, `v.maximum` | QS 5657–5697 |

### Long Text, Email, URL, Phone Number, Password
Same base, content rule and length limits as Short Text. Password placeholder default 8 (QS 5657).

### Country (country code)
| Setting | Key | Where |
|---|---|---|
| Starting country code | `s.defaultValue` | QS 1862 |
| Enable Search | `s.countryCodeSearchEnabled` | QS 1873 |

### Currency
| Setting | Key | Where |
|---|---|---|
| Which currencies to offer | `s.currencyOptionsType`: All `ALL`, Specific `SPECIFIC` | QS 1901 |
| Limit to these currencies | `s.specificCurrencies` | QS 1925 |
| Take the currency from another field | `s.currencyParentFieldId` | QS 1949 |
| Starting currency, Starting amount | `s.defaultValue.{currency, amount}` | QS 3219, 3239 |
| Require currency unit | `v.requireCurrencyUnit` | QS 5094 |
| Lowest / highest number allowed | `v.minimum`, `v.maximum` | QS 5595, 5611 |
| Decimal places | `s.decimalPrecision` | QS 5629 |

### Number, Counter
| Setting | Key | Where |
|---|---|---|
| Enforce integer | `s.isInteger` | QS 3413 |
| Prevent negative (Counter) | `s.preventNegative` | QS 3436 |
| Prefix Label, Suffix Label | `s.prefixLabel`, `s.suffixLabel` | QS 3542, 3550 |
| Number format | `v.contentRule`: Integer, Decimal, Commas, Both | QS 5137 |
| Decimal places | `v.decimalDigits` | QS 5252 |
| Allowed number range | `v.rangeType`: Custom, Min fixed max flexible, Min flexible max fixed | QS 5521 |
| Lowest / highest number allowed | `v.minimum`, `v.maximum` | QS 5541, 5566 |

### Single Select, Multi Select, Single Choice, Multiple Choice (choice types)
| Setting | Key | Where |
|---|---|---|
| Where the choices come from | `s.optionsType` / `s.optionsSource`: Custom, Master Table, Data Repository, Predefined, Unique Column Values, Assign Control Field, User List | QS 1983 |
| Custom: Separate choices with | `s.separateOptionsUsing` | QS 2760–2790 |
| Custom: Options | `s.customOptions` | QS 2789 |
| Custom: Starting value | `s.customDefaultValue` | QS 2797 |
| Custom: Choice cards (Tag, Description per choice) | `s.optionDetails` | `ChoiceCardSettings.tsx` 66, 72 |
| Table: Table, Master column to show | `s.masterFormId`, `s.masterFormColumn` | QS 2017, 2042 |
| Table: Same Master Evaluation | `s.isSameMaster` | QS 2070 |
| Table: Condition Mappings (Form Field → Master Column) | `s.masterFormConditionColumn` | QS 2079 |
| Table: Options depend on another field | `s.masterFormParentColumn` | QS 2199 |
| Table: Display All Data When Parent Empty | `s.showAllData` | QS 2241 |
| Starting value from the list | `s.defaultValueInSelectField`: None, user email, user full name, Login Username | QS 2251 |
| User list: Login Type | `s.loginType`: EZOFIS, Google, Microsoft | QS 2300 |
| User list: Additional Login Types | `s.additionalLoginTypes` | QS 2334 |
| User list: Has Same Form | `s.hasSameForm` | QS 2385 |
| Repository: Repository, Column to show, Options depend on another field | `s.repositoryId`, `s.repositoryField`, `s.repositoryFieldParent` | QS 2404, 2434, 2464 |
| Predefined: What should the list show? | `s.predefinedType`: USER, WORKSPACE, FOLDER, WORKFLOW | QS 2502 |
| Predefined: What to show for each item | `s.predefinedColumn` | QS 2538 |
| Predefined: Only people in these groups | `s.listUsersByGroup` | QS 2588 |
| Predefined: Options depend on another field | `s.predefinedParentColumn` | QS 2606 |
| Predefined: Start with | `s.defaultValueInSelectField` | QS 2634 |
| Unique Column Values: Form Field Column | `s.existingFieldId` | QS 2682 |
| Assign Control Field: Target Control Field | `s.parentFieldId` | QS 2719 |
| Allow to Add New Options | `s.allowToAddNewOptions` | QS 2869 |
| Bulk Actions (Select all) — multi | `s.bulkActionsEnabled` | QS 2914 |
| Allow Custom Entries + format | `s.allowCustomEntries`, `v.contentRule` | QS 2933, 2950 |
| Show Options Wrapper (border) | `s.showOptionsWrapper` | QS 2995 |
| QR Code Value Scan (Single Choice) | `s.qrCodeEnabled` | QS 3020 |
| Choices layout (items per row) | `s.optionsPerLine`: Auto, 1, 2, 3, 4, 6 | QS 3031 |
| Options depend on another field (filter) | `s.masterFormParentColumn`, `s.parentFieldId` | QS 3061 |
| Pre-select from Master (multi): Source Field, Master Column holding the values | `s.masterPreselectEnabled`, `s.masterPreselectSourceFieldId`, `s.masterPreselectColumn` | `MasterPreselectSettings.tsx` 70–106 |
| Choice that starts selected | `s.defaultValueType`: A fixed choice, Empty | QS 3141 |
| Fill with | `s.defaultValueInSelectField` | QS 3184 |
| Year choices (Single Select) | `s.hasYearType`, `s.yearType`: Calendar, Financial | QS 3305–3354 |
| Read values from QR (select) | `s.qrCodeEnabled`, `s.qrValue` | QS 3377 |
| Calculated Field Participation (Single Select) | `v.hasCalculatedField` | QS 5236 |
| How many must be picked (Multiple Choice) | `v.requiredValidation`: ANY, ALL | QS 5048 |
| Min / max selections (multi) | `v.minimum`, `v.maximum` | QS 5657–5697 |

### Date, Date & Time
| Setting | Key | Where |
|---|---|---|
| Start with | `s.dateDefaultValueType`: A fixed date, Today, Copy from another field | QS 3571 |
| Shift start, Shift end | `s.shiftStartFieldId`, `s.shiftEndFieldId` (time fields) | QS 3598, 3604 |
| Leave empty when + Equals | `s.shiftSkipFieldId`, `s.shiftSkipValue` | QS 3610, 3644 |
| Fixed date (and time) | `s.defaultValue` | QS 3664 |
| Copy the answer from another field | `s.parentDateFieldId` | QS 3686 |
| Days to add or subtract | `s.parentDateOffset` | QS 3715 |
| Allowed dates | `v.dateLimitType`: None, Min, Max, Range | QS 5271 |
| Days from today (min / max) | `v.minDateOffset`, `v.maxDateOffset` | QS 5294, 5319 |
| Earliest date, Latest date | `v.fixedStartDate`, `v.fixedEndDate` | QS 5344, 5362 |
| Time format (Date & Time) | `v.timeFormat` | QS 5137 |

### Time
| Setting | Key | Where |
|---|---|---|
| Start with | `s.timeDefaultValueType`: A fixed time, Now, Empty | QS 3753 |
| Pick Fixed Time | `s.defaultValue` | QS 3779 |
| Allowed times | `v.timeLimitType`: None, Min, Max, Range, Between two Time fields | QS 5387 |
| Hours from now (min / max) | `v.minTimeOffset`, `v.maxTimeOffset` | QS 5410, 5435 |
| Earliest / latest time from | `v.timeRangeStartFieldId`, `v.timeRangeEndFieldId` | QS 5460, 5466 |
| Earliest / latest time | `v.fixedStartTime`, `v.fixedEndTime` | QS 5478, 5496 |
| Time format | `v.timeFormat`: 12 / 24 hour | QS 5137 |

### File Upload
| Setting | Key | Where |
|---|---|---|
| Allow more than one file | `s.allowMultipleFiles` | QS 3805 |
| Show image and PDF thumbnails | `s.showImageThumbnails` | QS 3812 |
| Enable QR Upload | `s.qrCodeEnabled` | QS 3821 |
| File in Stage Only | `s.fileInStageOnly` | QS 3831 |
| Allowed file types | `v.allowedFileTypes`: pdf, jpg, png, docx, xlsx | QS 5704 |
| Largest file allowed (MB) | `v.maxFileSize` | QS 5744 |
| Expiry date field | `v.expiryFieldId` | QS 5764 |
| Fill from an uploaded document (OCR) | `v.assignOtherControls` | QS 5798 |

### Text Builder
Starting text `s.defaultValue` (QS 3843).

### Calculated
Formula `s.formulaTokens` (`FormulaBuilder.tsx`: Add field, operators, Add column sum 364), Live Formula `s.liveFormula` (QS 5120).

### Table, Dynamic Table
| Setting | Key | Where |
|---|---|---|
| Columns: add, delete, reorder | `s.tableColumns` | QS 3860–3885 |
| How rows are added | `s.rowsType`: users add, fixed, from a Number field | QS 4026 |
| Number of rows comes from | `s.rowCountFieldId` | QS 4087 |
| Row name | `s.rowLabelPrefix` | QS 4107 |
| Show "Same for all" option | `s.allowSameForAllRows` | QS 4124 |
| Number of rows | `s.fixedRowCount` | QS 4144 |
| Row Labels | `s.tableFixedRowLabels` | QS 4164 |
| Row selection | `s.rowSelection`: None, Single, Multiple | QS 4225 |
| Table layout | `s.tableViewMode`: grid, Advance (card rows) | QS 4250 |
| Allow import and export | `s.importExportEnabled`, `s.importOption` | QS 4285 |
| Show table totals | `s.showSummaryRow` | QS 4300 |
| Fill from QR or barcode scan | `s.qrCodeEnabled` | QS 4311 |
| Fill from a master form | `s.fillValueType` = MASTER | QS 4328 |
| Field that picks the master row, Table | `s.masterFormParentColumn`, `s.masterFormId` | QS 4345, 4377 |
| Which master column fills which table column | `s.masterFormTableColumns` | QS 4401 |
| Fill table rows from a document | `q.settings.aiSettings.lineItemSourceFieldId` | QS 4529 |

### Rating, Opinion Scale, Signature, Matrix, Yes/No, Full Name, Fill in the Blanks, Address
| Field | Setting | Key | Where |
|---|---|---|---|
| Rating | Icon style, Number of icons, Allow half stars | `s.iconType`, `s.iconCount`, `s.allowHalfRating` | QS 4588, 4605, 4617 |
| Opinion Scale | Captions low / middle / high, Scale range | `s.opinionLabels.{min,mid,max}`, `s.maxLevel` | QS 4633–4697 |
| Signature | Pen color, Allow more than one signature | `s.signaturePenColor`, `s.allowMultipleSignatures` | QS 4722, 4745 |
| Matrix | Matrix columns, Matrix rows, Pick one or many | `s.matrixColumns`, `s.matrixRows`, `s.matrixSelectionType` | QS 4761, 4782, 4800 |
| Yes/No | Text for Yes, Text for No, Show tick and cross icons | `s.yesLabel`, `s.noLabel`, `s.showYesNoIcons` | QS 4831, 4840, 4850 |
| Full Name | First / last name required, Ask for a middle name | `s.requireFirst`, `s.requireLast`, `s.showMiddle` | QS 4870, 4880, 4890 |
| Fill in the Blanks | Blanks mapping | `s.fibMapping` | QS 4907 |
| Address | Address style; Street and City (always asked); State, Postal code | `s.addressMode`, `s.requireState`, `s.requirePostalCode` | QS 4929–4986 |
| Divider | Line style | `s.dividerType` | QS 4977 |

## 5. Validation and rules (all fields)

| Setting | Key | Where |
|---|---|---|
| Required | `v.fieldRule`: REQUIRED / OPTIONAL | QS 5032 |
| Make these fields or panels required (rule list) | `v.mandatorySettings` | QS 5840–5965 |
| Lock these fields or panels (rule list, with not-equal) | `v.readonlySettings` | QS 5994–6143 |
| Show these fields or panels (rule list) | `v.enableSettings` | QS 6172–6296 |
| Show or hide this field or panels (logic rules) | `q.settings.logic` rules: field, condition, value, action, panel | QS 7046–7347 |

## 6. Outside data lookup (admins)

| Setting | Key | Where |
|---|---|---|
| Connection type | `lk.connectionType`: REST API, SQL, Oracle, Google Sheets, Salesforce | QS 6323 |
| Saved connection login | `lk.connectionId` | QS 6356 |
| Service or function name | `lk.hubName` | QS 6385 |
| Name column, Second-line column, Value column | `lk.columnNameInAPI`, `lk.secondaryName`, `lk.columnName` | QS 6399, 6410, 6421 |
| Send these answers to the service | `lk.syncFieldsForAPI` | QS 6434 |
| Options depend on another field, Name the service expects | `lk.parentField`, `lk.mappingField` | QS 6533, 6559 |
| Use the same connection | `lk.hasSameConnection` | QS 6570 |

## 7. Search field (match against other data)

| Setting | Key | Where |
|---|---|---|
| Match this field against other data | `s.isSearchField` | QS 6598 |
| Use this form's earlier entries | `s.hasSameForm` | QS 6622 |
| Fields to fill from earlier entries | `s.formSyncField` | QS 6646 |
| Master form | `s.searchFormId` | QS 6692 |
| Master field to match | `s.masterSyncField` | QS 6719 |
| Fields to fill from the match (Field on this form → master column) | `s.masterFormSyncSettings` | QS 6747–6877 |

## 8. Appearance and advanced

| Setting | Key | Where |
|---|---|---|
| Icon before / after the value | `s.prefixIcon`, `s.suffixIcon` | QS 6907, 6925 |
| Input pattern | `s.inputMask` | QS 6946 |
| Box style | `s.variant`: outlined, filled, minimal | QS 6957 |
| Pre-fill from URL | `s.prefillFromUrl` | QS 7024 |
| Unique Value Check | `s.uniqueCheck` | QS 7032 |

## 9. Table column settings

`TableColumnSettingsPanel.tsx` and the files it uses. Keys sit on the column's own `settings`.

| Setting | Key | Where |
|---|---|---|
| Column width | `size` | QS 1258 |
| Name shown on the form, Hint on hover, Can users change this column?, Required, Placeholder | `g.displayLabel`, `g.tooltip`, `g.visibility`, `v.fieldRule`, `s.placeholder` | Panel 329–384 |
| Separate choices with, Options, Where the choices come from | `s.separateOptionsUsing`, `s.customOptions`, source | Panel 396–428 |
| Lookup / Table / Built-in list sources, Options depend on another column, Same Master, Show all choices until the other column is filled | `s.masterFormColumn`, `s.parentFieldId`, `s.isSameMaster`, `s.showAllData`, `s.predefinedType` | Panel 459–616 |
| Formula, Type of text allowed | `s.formulaTokens`, `v.contentRule` | Panel 645–661, 798 |
| Fill from table: Table, Master column to copy | `s.masterFormColumn` | Panel 710, 728 |
| Read value from a QR code | `s.qrValue` | Panel 761, 862; Format 374; Choice 99 |
| Show a total for this column | `s.showColumnTotal` | Panel 786 |
| Decimal Digits, Min / Max Length, Step, Text before / after the value | `v.decimalDigits`, `v.minimum`, `v.maximum`, `s.step`, `s.prefixLabel`, `s.suffixLabel` | Panel 819–877 |
| Number range: Minimum, Maximum, Range, highest / lowest from a column | `v.minimum`, `v.maximum`, `v.rangeType`, `v.maximumNumberField`, `v.minimumNumberField` | `TableColumnNumberRange.tsx` 68–130 |
| Currency: Restricted list, Starting currency | `s.currencyOptionsType`, `s.specificCurrencies`, `s.defaultCurrency` | Format 179, 189 |
| File: allowed types, max size, more than one, stage only, show if answered, expiry date column, fill other columns from the document | `v.allowedFileTypes`, `v.maxFileSize`, `s.allowMultipleFiles`, `s.fileInStageOnly`, `v.answerIndicator`, `v.expiryFieldId`, `v.assignOtherControls` | Format 221–303 |
| Address Field, Fill part into | `s.isAddressField`, `s.addressMatchingFields` | Format 334, 344 |
| Date limits: Days from today, Start / End date | `v.dateLimitType`, `v.minDateOffset`, `v.maxDateOffset`, `v.fixedStartDate`, `v.fixedEndDate` | Format 404–428 |
| Time: format, allowed times, hours from current, from fields, start / end time | `v.timeFormat`, `v.timeLimitType`, `v.minTimeOffset`, `v.maxTimeOffset`, `v.timeRangeStartFieldId`, `v.timeRangeEndFieldId`, `v.fixedStartTime`, `v.fixedEndTime` | Format 452–543 |
| Choice column: Start with, Let users add their own choices, Year choices | `s.defaultValueType`, `s.allowToAddNewOptions`, `s.yearType` | Choice 77–105 |
| Rules: Lock when the value does not match, Conditional Mandatory, Conditional Read-Only | `v.readonlySettings`, `v.mandatorySettings` | Rule 123–192 |
| AI: Form Controls Validate, Compare With Documents, File Data Validate, Document Type Keyword, Needs a person to check | `ai.formControlValidate`, `ai.imageFileValidate`, `ai.fileDataValidate`, `ai.validateTypeKeyword`, `v.verificationRequired` | `TableColumnAiSettings.tsx` 140–266 |

## 10. Form, section and publish settings

| Setting | Key | Where |
|---|---|---|
| Form Name | form `name` | `GeneralSettings.tsx` 57, `common/Header.tsx` |
| Description | form `description` | `GeneralSettings.tsx` 67 |
| Master form access: Co-ordinators, Data entry users, View-only users | `g.superUser`, `g.entryUser`, `g.viewUser` | `MasterAccessSettings.tsx` (master forms only) |
| Layout | Single Page `SINGLE`, Classic Grid `CLASSIC`, Conversational `CONVERSATIONAL` | `GeneralSettings.tsx` 86 |
| Chat agent | chat agent id | `ChatAgentPicker.tsx` 26 (Conversational only) |
| Publish option | Draft / Published | `GeneralSettings.tsx` 144 |
| Publish panel: Form Name, Description, Display Layout, Checklist, Save Draft, Publish | — | `form/PublishSidebar.tsx`, `form/PublishModal.tsx` |
| Sections: title, description, add, duplicate, delete, move, lock | section props | `form/SectionHeader.tsx`, `form/Page.tsx`, `left-sidebar/LeftSidebar.tsx` |
| Section logic: field, condition (is, is not, contains, does not contain, greater, less, empty, not empty), value, action (Show, Hide, Enable, Disable) | section `logic` | `form/SectionLogic.tsx` |
| Ask AI (build or change the form) | — | `common/FormAIPanel.tsx` |

## 11. Kept but has no control

These keys are read by the runtime but no builder control writes them. They mostly come from V5 imports or other screens. The new UI keeps them as they are and never drops them on save.

`g.label`, `g.heading`, `g.layout`, `s.calculationRules`, `s.columns`, `s.isReadOnly`, `s.options`, `s.optionalChoice`, `s.preserveStructuredPhone`, `s.ratingIconCount`, `v.decimalValue`, `v.isCalculationEnabled`, `v.required`, `s.accept`.

Keys such as `g.initiateUsing`, `g.requestTabs`, `g.multiForm`, `g.slaSettings` belong to workflow settings, not the form builder.

## 12. Added to the design on 24 Dec

Artifact version `1798096394-7815`.

| Setting | Field | Where in the design |
|---|---|---|
| Same Master | Single Select, Multi Select, Single / Multiple Choice with choices from a table | Setup › "Where the choices come from" › Read the choices from a table. Turning it on hides "Only show rows where". |
| Show all choices while that field is empty | same | same card, after "Options depend on another field" is set |
| Has Same Form | choice types with User List | Setup › "Where the choices come from" › User List |
| Pre-select from a table, Source field, Table column holding the values | Multi Select, Multiple Choice, Chips | Setup › "<Type> settings" |
| Other columns to fill from this document | File Upload column in a table | column › Fill data › "Fill from an uploaded document" |
| Which table column fills which column of this table | Table filled from a table | Table › Fill data › Value comes from = A table. The targets are now this table's columns. |
| Form type, Who can use this table (Co-ordinators, Data entry users, View-only users) | the form | Form settings › General |
