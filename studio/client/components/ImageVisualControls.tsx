import {useId} from 'react';
import type {StudioScenePropValidationIssue} from '../studio-scene-props';

export const IMAGE_VISUAL_PROPERTY_NAMES = [
  'fit',
  'positionX',
  'positionY',
  'scale',
  'cropTop',
  'cropRight',
  'cropBottom',
  'cropLeft',
] as const;

type ImageVisualPropertyName =
  (typeof IMAGE_VISUAL_PROPERTY_NAMES)[number];

type ImageVisualValues = {
  readonly fit: 'cover' | 'contain' | 'fill';
  readonly positionX: number;
  readonly positionY: number;
  readonly scale: number;
  readonly cropTop: number;
  readonly cropRight: number;
  readonly cropBottom: number;
  readonly cropLeft: number;
};

type NumberControlProps = {
  readonly name: ImageVisualPropertyName;
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly disabled: boolean;
  readonly error: string | null;
  readonly onCommit: (name: ImageVisualPropertyName, value: number) => void;
};

const NumberControl = ({
  name,
  label,
  value,
  min,
  max,
  step,
  disabled,
  error,
  onCommit,
}: NumberControlProps) => {
  const id = useId();
  const rangeValue = Math.min(max, Math.max(min, value));
  return (
    <div className="editor-field image-controls__number">
      <label htmlFor={id}>{label}</label>
      <div className="image-controls__number-row">
        <input
          type="range"
          aria-label={`${label} slider`}
          min={min}
          max={max}
          step={step}
          value={rangeValue}
          disabled={disabled}
          onChange={(event) => onCommit(name, Number(event.target.value))}
        />
        <input
          id={id}
          type="number"
          className="editor-input"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-invalid={error !== null}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (event.target.value !== '' && Number.isFinite(next)) {
              onCommit(name, next);
            }
          }}
        />
      </div>
      {error !== null ? (
        <p className="editor-field__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
};

const readNumber = (
  props: Readonly<Record<string, unknown>>,
  name: KeyOfNumbers,
  fallback: number,
): number => {
  const value = props[name];
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : fallback;
};

type KeyOfNumbers = Exclude<ImageVisualPropertyName, 'fit'>;

export const getImageVisualValues = (
  props: Readonly<Record<string, unknown>>,
): ImageVisualValues => {
  const fit = props.fit;
  return {
    fit: fit === 'contain' || fit === 'fill' ? fit : 'cover',
    positionX: readNumber(props, 'positionX', 50),
    positionY: readNumber(props, 'positionY', 50),
    scale: readNumber(props, 'scale', 1),
    cropTop: readNumber(props, 'cropTop', 0),
    cropRight: readNumber(props, 'cropRight', 0),
    cropBottom: readNumber(props, 'cropBottom', 0),
    cropLeft: readNumber(props, 'cropLeft', 0),
  };
};

export const ImageVisualControls = ({
  props,
  errors,
  disabled,
  onChange,
}: {
  readonly props: Readonly<Record<string, unknown>>;
  readonly errors: readonly StudioScenePropValidationIssue[];
  readonly disabled: boolean;
  readonly onChange: (patch: Readonly<Record<string, unknown>>) => void;
}) => {
  const fitId = useId();
  const values = getImageVisualValues(props);
  const errorFor = (name: ImageVisualPropertyName): string | null => {
    return (
      errors.find((issue) => issue.path === name)?.message ?? null
    );
  };
  const commit = (name: ImageVisualPropertyName, value: number): void => {
    onChange({[name]: value});
  };

  return (
    <div className="image-controls">
      <div className="editor-props__heading">
        <div>
          <p className="panel__eyebrow">Visual framing</p>
          <h3>Image fit, crop, position, and scale</h3>
        </div>
        <div className="badge-row">
          <button
            type="button"
            className="button button--ghost editor-banner__action"
            disabled={disabled}
            onClick={() =>
              onChange({
                fit: 'cover',
                positionX: 50,
                positionY: 50,
                scale: 1,
                cropTop: 0,
                cropRight: 0,
                cropBottom: 0,
                cropLeft: 0,
              })
            }
          >
            Reset framing
          </button>
        </div>
      </div>
      <div className="editor-form-grid">
        <div className="editor-field">
          <label htmlFor={fitId}>Fit</label>
          <select
            id={fitId}
            className="editor-input"
            value={values.fit}
            disabled={disabled}
            aria-invalid={errorFor('fit') !== null}
            onChange={(event) => onChange({fit: event.target.value})}
          >
            <option value="cover">Cover</option>
            <option value="contain">Contain</option>
            <option value="fill">Fill</option>
          </select>
          {errorFor('fit') !== null ? (
            <p className="editor-field__error" role="alert">
              {errorFor('fit')}
            </p>
          ) : null}
        </div>
        <div className="editor-field image-controls__spacer" aria-hidden="true" />
        <NumberControl
          name="positionX"
          label="Position X (%)"
          value={values.positionX}
          min={0}
          max={100}
          step={1}
          disabled={disabled}
          error={errorFor('positionX')}
          onCommit={commit}
        />
        <NumberControl
          name="positionY"
          label="Position Y (%)"
          value={values.positionY}
          min={0}
          max={100}
          step={1}
          disabled={disabled}
          error={errorFor('positionY')}
          onCommit={commit}
        />
        <NumberControl
          name="scale"
          label="Scale"
          value={values.scale}
          min={0.25}
          max={3}
          step={0.05}
          disabled={disabled}
          error={errorFor('scale')}
          onCommit={commit}
        />
        <div className="editor-field image-controls__spacer" aria-hidden="true" />
        <NumberControl
          name="cropTop"
          label="Crop top (%)"
          value={values.cropTop}
          min={0}
          max={45}
          step={1}
          disabled={disabled}
          error={errorFor('cropTop')}
          onCommit={commit}
        />
        <NumberControl
          name="cropRight"
          label="Crop right (%)"
          value={values.cropRight}
          min={0}
          max={45}
          step={1}
          disabled={disabled}
          error={errorFor('cropRight')}
          onCommit={commit}
        />
        <NumberControl
          name="cropBottom"
          label="Crop bottom (%)"
          value={values.cropBottom}
          min={0}
          max={45}
          step={1}
          disabled={disabled}
          error={errorFor('cropBottom')}
          onCommit={commit}
        />
        <NumberControl
          name="cropLeft"
          label="Crop left (%)"
          value={values.cropLeft}
          min={0}
          max={45}
          step={1}
          disabled={disabled}
          error={errorFor('cropLeft')}
          onCommit={commit}
        />
      </div>
    </div>
  );
};
