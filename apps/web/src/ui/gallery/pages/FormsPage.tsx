import { useId, useState } from 'react';
import {
  CheckField,
  InlineError,
  Input,
  NumberField,
  NumberInput,
  RangeField,
  SearchField,
  Select,
  SwitchField,
} from '../../primitives.js';

const SELECT_OPTIONS = [
  { value: 'fit', label: 'Fit' },
  { value: '100%', label: '100% · ទំហំដើម' },
  { value: '200%', label: '200%' },
] as const;

export function FormsPage() {
  const errorInputId = useId();
  const [khmerText, setKhmerText] = useState('សួស្តី អ្នកទាំងអស់គ្នា · កាត់តវីដេអូ · Khmer Reel 01');
  const [invalidText, setInvalidText] = useState('ខ្ញុំស្រឡាញ់ប្រទេសកម្ពុជា');
  const [searchText, setSearchText] = useState('ភាគ ១ · Episode');
  const [selectValue, setSelectValue] = useState<'fit' | '100%' | '200%'>('fit');
  const [duration, setDuration] = useState(3.5);
  const [posX, setPosX] = useState(0);
  const [opacity, setOpacity] = useState(100);
  const [scale, setScale] = useState(100);
  const [checked, setChecked] = useState(true);
  const [switched, setSwitched] = useState(true);

  return (
    <div className="kator-gallery__grid">
      <section className="kator-gallery__card" aria-label="Text and search inputs">
        <h3 className="kator-gallery__card-title">Text &amp; Search Inputs</h3>
        <div className="kator-gallery__col">
          <SearchField
            ariaLabel="Search Khmer and English sm"
            value={searchText}
            onValueChange={setSearchText}
            size="sm"
          />
          <SearchField
            ariaLabel="Search Khmer and English md"
            value={searchText}
            onValueChange={setSearchText}
            size="md"
          />
          <SearchField
            ariaLabel="Search Khmer and English lg"
            value={searchText}
            onValueChange={setSearchText}
            size="lg"
          />
          <Input
            ariaLabel="Khmer text sm (28px min)"
            size="sm"
            value={khmerText}
            onValueChange={setKhmerText}
          />
          <Input
            ariaLabel="Khmer text lg (40px)"
            size="lg"
            value={khmerText}
            onValueChange={setKhmerText}
          />
          <Input
            ariaLabel="Invalid input example"
            ariaDescribedBy={errorInputId}
            invalid
            size="md"
            value={invalidText}
            onValueChange={setInvalidText}
          />
          <InlineError id={errorInputId}>
            Validation example: ខ្ញុំស្រឡាញ់ប្រទេសកម្ពុជា requires subtitle track support.
          </InlineError>
        </div>
      </section>

      <section className="kator-gallery__card" aria-label="Numeric and choice fields">
        <h3 className="kator-gallery__card-title">Numeric, Select &amp; Check Fields</h3>
        <div className="kator-gallery__row">
          <Select
            ariaLabel="Zoom select md"
            size="md"
            value={selectValue}
            options={SELECT_OPTIONS}
            onChange={setSelectValue}
          />
          <NumberInput
            ariaLabel="Duration input"
            size="sm"
            value={duration}
            min={0.5}
            max={15}
            step={0.5}
            unit="s"
            onValueChange={setDuration}
          />
          <NumberField label="X" ariaLabel="Position X" value={posX} unit="px" onCommit={setPosX} />
        </div>
        <RangeField
          label="Opacity"
          value={opacity}
          min={0}
          max={100}
          step={1}
          unit="%"
          onChange={setOpacity}
          onCommit={setOpacity}
        />
        <RangeField
          label="Scale"
          value={scale}
          min={50}
          max={200}
          step={25}
          unit="%"
          showTicks
          onChange={setScale}
          onCommit={setScale}
        />
        <div className="kator-gallery__row">
          <CheckField label="Preserve audio sync" checked={checked} onChange={setChecked} />
          <SwitchField label="Auto-duck music" checked={switched} onChange={setSwitched} />
          <SwitchField
            label="Download updates automatically"
            description="With a description, the switch moves to the end of the row."
            checked={switched}
            onChange={setSwitched}
          />
        </div>
      </section>
    </div>
  );
}
