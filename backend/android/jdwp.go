package android

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"time"
)

// jdwpIOTimeout 是 JDWP 读写单次操作的超时，防止 am attach-agent 失败回退到
// JDWP 时因目标进程无 JDWP 响应而永久阻塞。
const jdwpIOTimeout = 5 * time.Second

func Handshake(conn net.Conn) error {
	if err := conn.SetWriteDeadline(time.Now().Add(jdwpIOTimeout)); err != nil {
		return err
	}
	_, err := conn.Write([]byte(JDWPHandshake))
	if err != nil {
		return err
	}

	response := make([]byte, 14)
	if err := conn.SetReadDeadline(time.Now().Add(jdwpIOTimeout)); err != nil {
		return err
	}
	_, err = io.ReadFull(conn, response)
	if err != nil {
		return err
	}
	// 清除后续读写超时（命令交互由调用方控制）
	_ = conn.SetDeadline(time.Time{})

	if string(response) != JDWPHandshake {
		return errors.New("JDWP handshake failed: invalid response")
	}

	return nil
}

func SendCommand(conn net.Conn, cmd JDWPCommand) error {
	dataLen := len(cmd.Data)
	totalLen := int32(11 + dataLen)

	buf := new(bytes.Buffer)
	if err := binary.Write(buf, binary.BigEndian, totalLen); err != nil {
		return err
	}
	if err := binary.Write(buf, binary.BigEndian, cmd.ID); err != nil {
		return err
	}
	if err := buf.WriteByte(cmd.Flags); err != nil {
		return err
	}
	if err := buf.WriteByte(cmd.CommandSet); err != nil {
		return err
	}
	if err := buf.WriteByte(cmd.Command); err != nil {
		return err
	}
	if dataLen > 0 {
		if _, err := buf.Write(cmd.Data); err != nil {
			return err
		}
	}

	_, err := conn.Write(buf.Bytes())
	return err
}

func ReadReply(conn net.Conn) (*JDWPReply, error) {
	var length int32
	if err := binary.Read(conn, binary.BigEndian, &length); err != nil {
		return nil, err
	}

	if length < 11 {
		return nil, errors.New("invalid JDWP reply length")
	}

	data := make([]byte, length-4)
	if _, err := io.ReadFull(conn, data); err != nil {
		return nil, err
	}

	reply := &JDWPReply{
		ID:    int32(binary.BigEndian.Uint32(data[0:4])),
		Flags: data[4],
	}

	if reply.Flags&0x80 != 0 {
		if len(data) < 7 {
			return nil, errors.New("invalid JDWP error reply")
		}
		reply.ErrorCode = int16(binary.BigEndian.Uint16(data[5:7]))
		reply.Data = data[7:]
	} else {
		reply.ErrorCode = 0
		reply.Data = data[5:]
	}

	return reply, nil
}

func BuildLoadAgentData(agentPath string, options string) []byte {
	buf := new(bytes.Buffer)

	agentPathBytes := []byte(agentPath)
	binary.Write(buf, binary.BigEndian, int32(len(agentPathBytes)))
	buf.Write(agentPathBytes)

	optionsBytes := []byte(options)
	binary.Write(buf, binary.BigEndian, int32(len(optionsBytes)))
	buf.Write(optionsBytes)

	return buf.Bytes()
}

// ResumeJDWP 通过 JDWP 握手、发送 Version/Resume 并保持连接短暂活跃后 Dispose，
// 确保 Android 的 Debug.waitForDebugger()（200ms 轮询 isDebuggerConnected）能可靠感知调试器接入并放行。
func ResumeJDWP(jdwpPort int) error {
	addr := fmt.Sprintf("127.0.0.1:%d", jdwpPort)
	var lastErr error
	for i := 0; i < 8; i++ {
		if i > 0 {
			time.Sleep(150 * time.Millisecond)
		}
		conn, err := net.DialTimeout("tcp", addr, 2*time.Second)
		if err != nil {
			lastErr = err
			continue
		}
		if err := Handshake(conn); err != nil {
			conn.Close()
			lastErr = err
			continue
		}
		_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
		// 1. VirtualMachine.Version (1, 1) 激活 ART 调试会话
		if err := SendCommand(conn, JDWPCommand{
			ID:         1,
			Flags:      0,
			CommandSet: 1,
			Command:    1,
		}); err != nil {
			conn.Close()
			lastErr = err
			continue
		}
		_, _ = ReadReply(conn)

		// 2. VirtualMachine.Resume (1, 9) 恢复所有挂起线程
		if err := SendCommand(conn, JDWPCommand{
			ID:         2,
			Flags:      0,
			CommandSet: 1,
			Command:    9,
		}); err != nil {
			conn.Close()
			lastErr = err
			continue
		}
		_, _ = ReadReply(conn)

		// 3. 保持连接 500ms，确保 Debug.waitForDebugger() 的 200ms 轮询观察到 isDebuggerConnected()==true
		time.Sleep(500 * time.Millisecond)

		// 4. VirtualMachine.Dispose (1, 6) 优雅断开调试器
		_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
		_ = SendCommand(conn, JDWPCommand{
			ID:         3,
			Flags:      0,
			CommandSet: 1,
			Command:    6,
		})
		_, _ = ReadReply(conn)
		conn.Close()
		return nil
	}
	return fmt.Errorf("JDWP resume failed on port %d: %w", jdwpPort, lastErr)
}

func ParseVersion(data []byte) (string, error) {
	if len(data) < 4 {
		return "", errors.New("invalid version data")
	}

	descLen := int(binary.BigEndian.Uint32(data[0:4]))
	if len(data) < 4+descLen {
		return "", errors.New("invalid version description length")
	}

	return string(data[4 : 4+descLen]), nil
}
