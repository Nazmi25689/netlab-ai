/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#F8FAFC',
        surface: '#FFFFFF',
        line: '#E2E8F0',
        ink: {
          DEFAULT: '#0F172A',
          muted: '#475569',
          faint: '#94A3B8',
        },
        brand: {
          DEFAULT: '#2563EB',
          soft: '#EFF6FF',
          hover: '#1D4ED8',
        },
        ok: {
          DEFAULT: '#10B981',
          deep: '#047857',
          soft: '#ECFDF5',
        },
        danger: {
          DEFAULT: '#EF4444',
          deep: '#B91C1C',
          soft: '#FEF2F2',
        },
        warn: {
          DEFAULT: '#F59E0B',
          deep: '#B45309',
          soft: '#FFFBEB',
        },
      },
      fontFamily: {
        sans: ['Inter', 'PingFang SC', 'Microsoft YaHei', 'sans-serif'],
        mono: ['JetBrains Mono', 'Consolas', 'ui-monospace', 'monospace'],
      },
    },
  },
  plugins: [],
};
