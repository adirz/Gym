/** Every text size follows the size picked in Settings; line heights are unitless so they follow too. */
const text = (rem, lineHeight) => [`calc(${rem}rem * var(--text-scale, 1))`, { lineHeight: String(lineHeight) }];

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    fontSize: {
      '3xs': text(0.6875, 1.35),
      '2xs': text(0.75, 1.35),
      xs: text(0.8125, 1.35),
      sm: text(0.875, 1.4),
      base: text(1, 1.45),
      lg: text(1.125, 1.4),
      xl: text(1.25, 1.35),
      '2xl': text(1.5, 1.3),
      '3xl': text(1.875, 1.2),
      '4xl': text(2.25, 1.1),
      '5xl': text(3, 1.05),
      // Six labels share one row at the bottom, so they stop growing earlier
      nav: ['min(calc(0.6875rem * var(--text-scale, 1)), 2.95vw, 0.875rem)', { lineHeight: '1.2' }],
    },
    extend: {
      colors: {
        surface: {
          950: '#090d16',
          900: '#0f1624',
          800: '#162033',
          700: '#1f2d45',
        },
        accent: {
          500: '#10b981',
          400: '#34d399',
        },
      },
    },
  },
  plugins: [],
};
