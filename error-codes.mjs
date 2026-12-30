// The Korean detail remains in the wire response for older clients and logs.
export const errorMessages={
  INVALID_LOGIN:"아이디 또는 비밀번호를 확인하세요.",
  INVALID_OTP:"인증번호가 잘못되었거나 이미 사용되었습니다.",
  SESSION_EXPIRED:"관리자 접속권이 만료되었습니다.",
  RATE_LIMITED:"잠시 후 다시 시도하세요.",
  ADMIN_REQUIRED:"관리자 권한이 필요합니다.",
  BOARD_FORBIDDEN:"대시보드 접근 권한이 없습니다.",
  DATA_CONFIG:"산업 데이터 서버의 포트와 서비스 키를 설정하세요.",
  DATA_UNAVAILABLE:"Java 데이터 서버와 서비스 키를 확인하세요.",
  BOARD_INVALID:"제목, 위젯 범위와 연결된 설비 속성을 확인하세요.",
  DEVICE_NOT_FOUND:"장치를 찾을 수 없습니다.",
  REQUEST_FAILED:"요청 처리 실패",
};
const byMessage=new Map(Object.entries(errorMessages).map(([code,message])=>[message,code]));
export const errorCode=message=>byMessage.get(message);
