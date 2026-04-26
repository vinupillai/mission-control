export default {
  content: ['./src/ui/**/*.{ts,tsx,html}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        bg: { DEFAULT: '#0a0a0c', subtle: '#15151a', muted: '#1f1f26' },
        border: { DEFAULT: '#27272f', subtle: '#1f1f26' },
        text: { DEFAULT: '#e4e4e7', muted: '#a1a1aa', subtle: '#71717a' },
        accent: { DEFAULT: '#7c3aed', hover: '#8b5cf6' },
      },
    },
  },
  plugins: [],
};
