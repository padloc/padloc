import { css } from "lit";

export const responsive = css`
    @media (min-width: 801px) {
        .narrow-only {
            display: none !important;
        }
    }

    @media (max-width: 800px) {
        .wide-only {
            display: none !important;
        }
    }
`;
