import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const OPTIONS = [
  { value: "6", label: "6H" },
  { value: "24", label: "24H" },
  { value: "168", label: "7D" },
  { value: "720", label: "30D" },
];

interface RangeToggleProps {
  hours: number;
  onChange: (hours: number) => void;
}

export function RangeToggle({ hours, onChange }: RangeToggleProps) {
  return (
    <ToggleGroup
      type="single"
      value={String(hours)}
      onValueChange={(value) => {
        if (value) onChange(Number(value));
      }}
      aria-label="Time range"
    >
      {OPTIONS.map((option) => (
        <ToggleGroupItem key={option.value} value={option.value} aria-label={`Show ${option.label}`}>
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
