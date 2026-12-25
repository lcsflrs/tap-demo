import { gql } from "@apollo/client";

export const REQUEST_EMAIL_OTP = gql`
  mutation RequestEmailOtp($input: RequestEmailOtpInput!) {
    requestEmailOtp(input: $input) {
      ok
      expiresInSeconds
    }
  }
`;

export const VERIFY_EMAIL_OTP = gql`
  mutation VerifyEmailOtp($input: VerifyEmailOtpInput!) {
    verifyEmailOtp(input: $input) {
      token
      status
      pendent
      hasCreditCard
      user {
        id
        name
        email
        image
        operator
      }
    }
  }
`;

export const SIGN_IN_GOOGLE = gql`
  mutation SignInGoogle($input: SignInGoogleInput!) {
    signInGoogle(input: $input) {
      token
      status
      pendent
      hasCreditCard
      user {
        id
        name
        email
        image
        operator
      }
    }
  }
`;

/** CPF e telefone no auth (ADR-018); devolve a sessão nova. */
export const SUBMIT_PENDENT_DATA = gql`
  mutation SubmitPendentData($input: SubmitPendentDataInput!) {
    submitPendentData(input: $input) {
      token
      status
      pendent
      hasCreditCard
      user {
        id
        name
        email
        image
        operator
      }
    }
  }
`;
